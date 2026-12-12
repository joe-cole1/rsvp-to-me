"use server";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { getSession, writeSessionCookie } from "@/lib/session";
import { getRequestLocale } from "@/i18n/server";
import { resolveLocale } from "@/i18n/config";
import { isLoginService, type LoginService } from "@/lib/notifications/channels";
import {
  binding,
  budget,
  config,
  consume,
  digest,
  eligible,
  issue,
  lockAccount,
  newSession,
  normalizeSource,
  recentMs,
  services,
  starts,
  type Binding,
  type Tx,
} from "@/lib/login-methods";
import { enqueue, enqueueProof } from "@/lib/login-delivery";
import { claimable } from "@/lib/login-claims";
import { retireChangedAccountConnection } from "@/lib/notifications/lifecycle";
import { rateLimit } from "@/lib/rateLimit";
import { hashToken } from "@/lib/hash";
import { logger, safeErrorFields } from "@/lib/logger";

export async function contactMethods() {
  const session = await getSession();
  if (!session?.sessionId) return null;
  const userId = session.userId;
  const settings = await config();
  const enabled = await services(settings, session.role);
  const rows = await db.signInMethod.findMany({
    where: { userId, revokedAt: null },
    include: { delivery: true },
  });
  const methods = rows.flatMap((r) =>
    r.delivery && isLoginService(r.service)
      ? [
          {
            service: r.service,
            destination: r.delivery.destination,
            verified: !!r.verifiedAt,
            connectionId: r.delivery.connectionId,
          },
        ]
      : []
  );
  const connections = await db.notificationConnection.findMany({
    where: {
      userId,
      channel: "apprise",
      status: "ACTIVE",
      revokedAt: null,
      verifiedAt: { not: null },
    },
    select: { id: true, providerKey: true, label: true },
  });
  const addresses = await db.notificationConnection.findMany({
    where: {
      userId,
      channel: { not: "apprise" },
      verifiedAt: { not: null },
      status: "ACTIVE",
      revokedAt: null,
    },
    select: { id: true, channel: true, destination: true },
  });
  const personal = connections.flatMap((c) => {
    const service = c.providerKey === "telegram" ? "personal_telegram" : c.providerKey;
    return service &&
      isLoginService(service) &&
      !starts(service) &&
      (enabled.includes(service) || methods.some((m) => m.connectionId === c.id))
      ? [{ service, id: c.id, label: c.label }]
      : [];
  });
  return {
    enabled,
    methods,
    personal,
    bot: settings.telegram_bot_username ?? null,
    matches: addresses
      .filter((a) =>
        methods.some(
          (m) => m.service === a.channel && m.verified && m.destination === a.destination
        )
      )
      .map((a) => a.id),
  };
}

const request = z.strictObject({
  service: z.string().max(40),
  value: z.string().max(150).default(""),
  notify: z.boolean().default(false),
  remove: z.boolean().default(false),
  contact: z.string().max(128).optional(),
  check: z.string().max(40).optional(),
  invite: z.string().max(128).optional(),
});
const continuation = z.strictObject({
  flow: z.string().regex(/^[a-f0-9]{48}$/),
  code: z.string().regex(/^\d{6}$/),
});
type Intent = {
  service: LoginService;
  target: Binding;
  notify: boolean;
  remove: boolean;
  previous: string | null;
  authority: string;
  checkedAt: number;
};
type Result = { state: "error" | "last" | "identity" | "done" | "code" | "check"; flow?: string };
const error = { state: "error" } as const;

async function notification(tx: Tx, userId: string, target: Binding) {
  const { channel, destination, botId } = target;
  if (!destination) return;
  const row = await tx.notificationConnection.findFirst({
    where: { userId, channel, status: { not: "PENDING" } },
  });
  if (row && row.status === "ACTIVE" && row.destination !== destination)
    throw new Error("Existing notification connection");
  const data = {
    destination,
    botId,
    verifiedAt: new Date(),
    status: "ACTIVE" as const,
    revokedAt: null,
  };
  if (row) await tx.notificationConnection.update({ where: { id: row.id }, data });
  else await tx.notificationConnection.create({ data: { userId, channel, ...data } });
}

export async function changeMethod(raw: unknown): Promise<Result> {
  const session = await getSession();
  if (!session?.sessionId) return error;
  const { userId, sessionId } = session;
  const locale = await getRequestLocale();
  const next = continuation.safeParse(raw);
  const begin = request.safeParse(raw);
  if (!next.success && !begin.success) return error;
  if (
    !(
      await rateLimit(
        digest("profile", userId, next.success ? "verify" : "send"),
        next.success ? 10 : 5,
        next.success ? 600 : 900
      )
    ).success
  )
    return error;
  try {
    const result = await db.$transaction(async (tx) => {
      await lockAccount(tx, userId);
      const live = await tx.session.findFirst({
        where: {
          id: sessionId,
          userId,
          expiresAt: { gt: new Date() },
          user: { deletedAt: null, deletionScheduledAt: null },
        },
      });
      if (!live?.methodId) return error;
      const rows = await tx.signInMethod.findMany({
        where: { userId, revokedAt: null },
        include: { delivery: true },
      });
      const map = await config(tx);
      const enabled = await services(
        map,
        (await tx.user.findUniqueOrThrow({ where: { id: userId } })).role
      );
      let intent: Intent;
      let confirmed = false;
      const flow = randomBytes(24).toString("hex");
      if (next.success) {
        const row = await tx.magicToken.findFirst({
          where: {
            flowId: next.data.flow,
            userId,
            originSessionId: sessionId,
            used: false,
            type: { in: ["IDENTITY_CHECK", "METHOD_CHANGE"] },
          },
        });
        if (
          !row?.metadata ||
          !row.channel ||
          !(await eligible(tx, userId, { ...row, channel: row.channel }, row.methodId))
        )
          return error;
        intent = JSON.parse(row.metadata);
        if (!(await consume(tx, row, next.data.code))) return error;
        if (row.type === "IDENTITY_CHECK") {
          if (!row.methodId || row.methodId !== intent.authority) return error;
          intent.checkedAt = Date.now();
        } else confirmed = true;
      } else {
        if (!begin.success) return error;
        const { service, remove, notify, check, invite } = begin.data;
        if (!isLoginService(service)) return error;
        const old = rows.find((r) => r.service === service);
        if (remove && !old?.delivery) return error;
        let value = begin.data.value;
        if (begin.data.contact && starts(service)) {
          const address = await tx.notificationConnection.findFirst({
            where: {
              userId,
              id: begin.data.contact,
              channel: service,
              status: "ACTIVE",
              verifiedAt: { not: null },
              revokedAt: null,
            },
          });
          if (!address) return error;
          value = address.destination;
        }
        if (invite) {
          const invitation = await tx.coHostInvitation.findFirst({
            where: { token: hashToken(invite), expiresAt: { gt: new Date() } },
          });
          if (!invitation || service !== "email" || remove) return error;
          value = invitation.email;
        }
        const conn = !starts(service)
          ? await tx.notificationConnection.findFirst({
              where: { userId, id: value, channel: "apprise", revokedAt: null },
            })
          : null;
        const target: Binding =
          remove && old?.delivery
            ? binding(old.delivery)
            : {
                channel: service,
                destination: normalizeSource(service, value),
                botId: service === "telegram" ? map.telegram_bot_id : null,
                connectionId: conn?.id ?? null,
                connectionGeneration: conn?.generation ?? null,
              };
        if (
          !remove &&
          (!(target.destination || target.connectionId) ||
            !(await eligible(tx, userId, target, null)))
        )
          return error;
        const current = rows.find((r) => r.id === live.methodId && r.verifiedAt);
        const recent =
          current &&
          Date.now() - live.authenticatedAt.getTime() <= recentMs &&
          !(remove && current.id === old?.id);
        const authority = recent ? current : rows.find((r) => r.service === check && r.verifiedAt);
        if (!authority?.delivery || (remove && old?.id === authority.id))
          return { state: "identity" } as const;
        intent = {
          service,
          target,
          remove,
          notify,
          previous: old?.id ?? null,
          authority: authority.id,
          checkedAt: live.authenticatedAt.getTime(),
        };
        if (!recent) {
          if (!(await eligible(tx, userId, authority.delivery, authority.id))) return error;
          const proof = await issue(
            tx,
            userId,
            authority.delivery,
            authority.id,
            "IDENTITY_CHECK",
            flow,
            JSON.stringify(intent),
            sessionId
          );
          return { state: "check", flow, proof } as const;
        }
      }
      const { service, target, remove, previous, authority, checkedAt } = intent;
      const old = rows.find((r) => r.service === service);
      if (
        (old?.id ?? null) !== previous ||
        !rows.some((r) => r.id === authority && r.verifiedAt) ||
        Date.now() - checkedAt > recentMs
      )
        return error;
      if (!remove) {
        if (!(await eligible(tx, userId, target, null))) return error;
        if (!confirmed) {
          const limit = await rateLimit(
            digest("change", budget(service, target.destination ?? target.connectionId ?? "")),
            3,
            3600
          );
          if (!limit.success) return error;
          const proof = await issue(
            tx,
            userId,
            target,
            null,
            "METHOD_CHANGE",
            flow,
            JSON.stringify(intent),
            sessionId
          );
          return { state: "code", flow, proof } as const;
        }
      }
      if (
        !rows.some(
          (r) =>
            r.id !== previous && r.verifiedAt && starts(r.service) && enabled.includes(r.service)
        ) &&
        (remove || !starts(service))
      )
        return { state: "last" } as const;
      const now = new Date();
      if (old) {
        await tx.signInMethod.update({ where: { id: old.id }, data: { revokedAt: now } });
        if (
          (service === "email" || service === "sms") &&
          old.delivery?.destination &&
          (remove || old.delivery.destination !== target.destination)
        )
          await retireChangedAccountConnection(userId, service, old.delivery.destination, tx);
      }
      let methodId = authority;
      if (!remove) {
        const added = await tx.signInMethod.create({
          data: { userId, service, verifiedAt: now, delivery: { create: binding(target) } },
        });
        methodId = added.id;
        if (intent.notify) await notification(tx, userId, target);
        if (target.destination)
          await claimable(
            tx,
            userId,
            [{ channel: service, destination: target.destination }],
            true
          );
      }
      const value = remove ? null : target.destination;
      if (service === "email" || service === "sms")
        await tx.user.update({
          where: { id: userId },
          data: service === "email" ? { email: value } : { phone: value },
        });
      await tx.session.deleteMany({ where: { userId } });
      await tx.magicToken.updateMany({
        where: { userId, used: false },
        data: { used: true, usedAt: now },
      });
      await tx.welcomeReference.deleteMany({ where: { userId } });
      const renewed = await newSession(tx, userId, methodId, remove ? new Date(checkedAt) : now);
      const notices = rows.flatMap((r) =>
        r.delivery && r.verifiedAt ? [binding(r.delivery)] : []
      );
      if (!remove) notices.push(target);
      return { state: "done", renewed, notices } as const;
    });
    if (result.state === "check" || result.state === "code") {
      enqueueProof(result.proof, locale);
      return { state: result.state, flow: result.flow };
    }
    if (result.state === "done") {
      await writeSessionCookie(result.renewed.session);
      const sent = new Set<string>();
      for (const target of result.notices) {
        const key = JSON.stringify(target);
        if (!sent.has(key))
          enqueue({
            userId,
            target,
            locale: resolveLocale(result.renewed.user.preferredLocale, locale),
          });
        sent.add(key);
      }
    }
    return { state: result.state };
  } catch (err) {
    logger.warn("auth.method_failed", safeErrorFields(err));
    return error;
  }
}
