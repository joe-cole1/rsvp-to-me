"use server";

import { randomBytes } from "node:crypto";
import { z } from "zod";
import { getRequestLocale, getRequestTranslator } from "@/i18n/server";
import { resolveLocale } from "@/i18n/config";
import { db } from "@/lib/db";
import { enqueue, enqueueProof } from "@/lib/login-delivery";
import {
  binding,
  config,
  consume,
  digest,
  eligible,
  issue,
  lockAccount,
  recentMs,
  starts,
  type Tx,
} from "@/lib/login-methods";
import {
  completeMethodChange,
  markIdentityCheck,
  requireRecentSession,
  usableMethodIds,
} from "@/lib/method-policy";
import { isLoginService } from "@/lib/notifications/channels";
import { publicMethods, resolveProvider } from "@/lib/oidc-config";
import { replacementReceipt } from "@/lib/oidc-account";
import { rateLimit } from "@/lib/rateLimit";
import { getSession, writeSessionCookie } from "@/lib/session";
import { logger, safeErrorFields } from "@/lib/logger";

async function currentSession(tx: Tx, userId: string, sessionId: string) {
  await lockAccount(tx, userId);
  return tx.session.findFirst({
    where: {
      id: sessionId,
      userId,
      expiresAt: { gt: new Date() },
      user: { deletedAt: null, deletionScheduledAt: null, id: { not: "system" } },
      method: { userId, revokedAt: null, verifiedAt: { not: null } },
    },
    select: { methodId: true, authenticatedAt: true },
  });
}

export async function securityMethods() {
  const session = await getSession();
  if (!session?.sessionId) return null;
  const t = await getRequestTranslator();
  const { userId, sessionId } = session;
  return db.$transaction(async (tx) => {
    const live = await currentSession(tx, userId, sessionId);
    if (!live) return null;
    const map = await config(tx);
    const options = publicMethods(map);
    const ids = await usableMethodIds(tx, userId, map);
    const rows = await tx.signInMethod.findMany({
      where: { userId, revokedAt: null, verifiedAt: { not: null } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        service: true,
        createdAt: true,
        passkey: { select: { name: true, lastUsedAt: true } },
        federated: { select: { provider: true, issuer: true, lastUsedAt: true } },
        delivery: true,
      },
    });
    const custom = resolveProvider("custom", map);
    const previous = rows.find(
      (m) => m.federated?.provider === "custom" && m.federated.issuer !== map.oidc_custom_issuer
    );
    // A private endpoint may prove identity after sign-in, but cannot start a login.
    const methods = await Promise.all(
      rows.map(async (m) => {
        const provider = options.providers.find((p) => p.id === m.federated?.provider);
        const available =
          ids.includes(m.id) ||
          (!!m.delivery && !starts(m.service) && (await eligible(tx, userId, m.delivery, m.id)));
        return {
          id: m.id,
          current: m.id === live.methodId,
          available,
          delivery: m.delivery && isLoginService(m.service) ? m.service : null,
          provider: provider?.id ?? null,
          passkey: !!m.passkey,
          label:
            m === previous
              ? t("Ui.SecurityMethods.previous")
              : (m.passkey?.name ?? provider?.label ?? m.federated?.provider ?? ""),
          createdAt: m.createdAt,
          lastUsedAt: m.passkey?.lastUsedAt ?? m.federated?.lastUsedAt ?? null,
          last: ids.length === 1 && ids[0] === m.id,
        };
      })
    );
    return {
      ...options,
      methods,
      recent: Date.now() - live.authenticatedAt.getTime() <= recentMs,
      addProviders: options.providers.flatMap((p) => {
        const connected = methods.some((m) => m.provider === p.id);
        const replaceMethodId =
          p.id === "custom" && previous && custom
            ? replacementReceipt(previous, custom)
            : undefined;
        if (connected && !replaceMethodId) return [];
        return [
          {
            ...p,
            replaceMethodId,
            requiresCheck: !!replaceMethodId && previous?.id === live.methodId,
          },
        ];
      }),
      recoveryHint: ids.length === 1,
    };
  });
}

// The client checks browser support first. A conditional write also handles
// simultaneous tabs, so only one compatible visit offers the invitation.
export async function claimPasskeyOffer() {
  const session = await getSession();
  if (!session?.sessionId) return false;
  const { userId, sessionId } = session;
  return db.$transaction(async (tx) => {
    const live = await currentSession(tx, userId, sessionId);
    if (
      !live ||
      Date.now() - live.authenticatedAt.getTime() > recentMs ||
      !publicMethods(await config(tx)).passkeys
    )
      return false;
    const claimed = await tx.user.updateMany({
      where: {
        id: userId,
        passkeyOfferedAt: null,
        methods: { none: { kind: "passkey", revokedAt: null } },
      },
      data: { passkeyOfferedAt: new Date() },
    });
    return claimed.count === 1;
  });
}

const id = z.string().min(1).max(128);
const check = z.union([
  z.strictObject({ methodId: id }),
  z.strictObject({
    flow: z.string().regex(/^[a-f0-9]{48}$/),
    code: z.string().regex(/^[0-9]{6}$/),
  }),
]);
const error = { state: "error" } as const;

export async function checkSecurityCode(raw: unknown) {
  const parsed = check.safeParse(raw);
  const session = await getSession();
  if (!parsed.success || !session?.sessionId) return error;
  const { userId, sessionId } = session;
  const data = parsed.data;
  const sending = "methodId" in data;
  if (
    !(
      await rateLimit(
        digest("profile", userId, sending ? "send" : "verify"),
        sending ? 5 : 10,
        sending ? 900 : 600
      )
    ).success
  )
    return error;
  const locale = await getRequestLocale();
  const result = await db.$transaction(async (tx) => {
    if (!(await currentSession(tx, userId, sessionId))) return error;
    if (sending) {
      const method = await tx.signInMethod.findFirst({
        where: {
          id: data.methodId,
          userId,
          kind: "delivery",
          verifiedAt: { not: null },
          revokedAt: null,
        },
        include: { delivery: true },
      });
      if (!method?.delivery || !(await eligible(tx, userId, method.delivery, method.id)))
        return error;
      const flow = randomBytes(24).toString("hex");
      // A generic check has no pending contact change. The contact editor
      // requires intent metadata and cannot consume this challenge.
      const proof = await issue(
        tx,
        userId,
        method.delivery,
        method.id,
        "IDENTITY_CHECK",
        flow,
        null,
        sessionId
      );
      return { state: "code", flow, proof } as const;
    }
    const row = await tx.magicToken.findFirst({
      where: {
        userId,
        originSessionId: sessionId,
        flowId: data.flow,
        type: "IDENTITY_CHECK",
        used: false,
        metadata: null,
      },
    });
    if (
      !row?.methodId ||
      !row.channel ||
      !(await eligible(tx, userId, { ...row, channel: row.channel }, row.methodId)) ||
      !(await consume(tx, row, data.code))
    )
      return error;
    await markIdentityCheck(tx, userId, sessionId, row.methodId);
    return { state: "done" } as const;
  });
  if (result.state === "code") {
    enqueueProof(result.proof, locale);
    return { state: "code", flow: result.flow } as const;
  }
  return result;
}

const edit = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("rename"),
    methodId: id,
    name: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[^\p{Cc}\p{Cf}]+$/u),
  }),
  z.strictObject({ type: z.literal("remove"), methodId: id }),
]);

export async function editSecurityMethod(raw: unknown) {
  const parsed = edit.safeParse(raw);
  const session = await getSession();
  if (!parsed.success || !session?.sessionId) return error;
  const { userId, sessionId } = session;
  const data = parsed.data;
  const locale = await getRequestLocale();
  try {
    const result = await db.$transaction(async (tx) => {
      const live = await requireRecentSession(tx, userId, sessionId);
      const method = await tx.signInMethod.findFirst({
        where: {
          id: data.methodId,
          userId,
          kind: { in: ["passkey", "federated"] },
          revokedAt: null,
          verifiedAt: { not: null },
        },
        select: { id: true, kind: true },
      });
      if (!method || !live.methodId) return error;
      if (data.type === "rename") {
        if (method.kind !== "passkey") return error;
        await tx.passkey.update({ where: { id: method.id }, data: { name: data.name } });
        // A label has no effect on credential or session authority.
        return { state: "renamed" } as const;
      }
      const survivors = await usableMethodIds(tx, userId);
      if (!survivors.some((id) => id !== method.id)) return { state: "last" } as const;
      if (method.id === live.methodId) return { state: "identity" } as const;
      const contacts = await tx.signInMethod.findMany({
        where: { userId, kind: "delivery", verifiedAt: { not: null }, revokedAt: null },
        select: { delivery: true },
      });
      await tx.signInMethod.delete({ where: { id: method.id } });
      const renewed = await completeMethodChange(tx, userId, live.methodId, live.authenticatedAt);
      return { state: "done", renewed, contacts } as const;
    });
    if (result.state !== "done") return result;
    await writeSessionCookie(result.renewed.session);
    for (const { delivery } of result.contacts) {
      if (delivery && !delivery.revokedAt)
        enqueue({
          userId,
          target: binding(delivery),
          locale: resolveLocale(result.renewed.user.preferredLocale, locale),
        });
    }
    return { state: "done" } as const;
  } catch (err) {
    if (err instanceof Error && err.message === "Identity check required")
      return { state: "identity" } as const;
    logger.warn("auth.method_failed", safeErrorFields(err));
    return error;
  }
}
