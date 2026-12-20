import { logSafe } from "./logger";
import { randomBytes } from "node:crypto";
import { saveInstallationLocale } from "@/i18n/installation";
import { writeSessionCookie } from "./session";
import { matchesInitialAdminEmail } from "./admin-promotion";
import {
  lockAccount,
  issue,
  consume,
  newSession,
  digest,
  normalizeSource,
  eligible,
  budget,
  starts,
  type Tx,
  recentMs,
  resolveLoginServices,
} from "./login-methods";
import { isLoginService, LOGIN_SERVICES } from "./notifications/channels";
import { supportsDestination } from "./delivery-routes";
import { claimable } from "./login-claims";
import { rateLimit } from "./rateLimit";
import { logger, safeErrorFields } from "@/lib/logger";
import { RegisterHostSchema } from "@/lib/schemas";
import { cookies } from "next/headers";
import { LOCALE_COOKIE } from "@/i18n/config";
import { adoptLoginLocale, writeLocaleCookie } from "@/i18n/preferences";
import { getRequestTranslator } from "@/i18n/server";
import type { User } from "@/app/generated/prisma/client";
import { db } from "./db";
import { hashToken } from "./hash";
import { isSafeRedirect } from "./safe-redirect";

export function looksLikePhone(s: string): boolean {
  // Accepts +1234567890 or 10+ digit strings with optional spaces/dashes/parens
  return /^\+?[\d\s\-().]{7,}$/.test(s.trim()) && s.replace(/\D/g, "").length >= 7;
}

export { normalizePhone } from "./phone";

export { isSafeRedirect };

export async function isOpenRegistrationActive(): Promise<boolean> {
  try {
    const config = await db.systemConfig.findUnique({ where: { key: "open_registration" } });
    if (config) {
      return config.value === "true";
    }
  } catch (err) {
    logger.warn("auth.registration_config_failed", safeErrorFields(err));
  }
  return process.env.OPEN_REGISTRATION === "true";
}

export function defaultSource(identifier: string) {
  return looksLikePhone(identifier) ? "sms" : "email";
}
export type LoginOptions = { source?: string; target?: string; previous?: string; decoy?: boolean };
export async function requestLogin(
  identifier: string,
  redirect?: string,
  registration?: string,
  options: LoginOptions = {}
) {
  const source = options.source ?? defaultSource(identifier),
    target = options.target ?? source;
  const value = normalizeSource(source, identifier);
  const id = randomBytes(24).toString("hex");
  const empty = { id, challenge: null };
  if (!value || !starts(source) || !isLoginService(target)) return empty;
  const identifierHash = digest(source, value);
  const flow = { id, source, target, identifierHash, expiresAt: new Date(Date.now() + recentMs) };
  if (options.decoy) {
    await Promise.all([db.authFlow.create({ data: flow }), resolveLoginServices(db)]);
    return empty;
  }
  const owner = await db.accountLoginIdentity.findFirst({
    where: {
      channel: source,
      destination: value,
      revokedAt: null,
      method: { revokedAt: null, user: { deletedAt: null } },
    },
    include: { method: true },
  });
  const userId = owner?.method.userId;
  const destination = await db.accountLoginIdentity.findFirst({
    where: {
      channel: target,
      revokedAt: null,
      method: { userId: userId ?? "system", revokedAt: null },
    },
  });
  const limits = await Promise.all([
    rateLimit(digest("request", userId ?? identifierHash), 5, 600),
    rateLimit(
      digest(
        "delivery",
        budget(target, destination?.destination ?? destination?.connectionId ?? identifierHash)
      ),
      5,
      600
    ),
  ]);
  const challenge = await db.$transaction(async (tx) => {
    await tx.authFlow.create({ data: flow });
    if (!owner || !userId || !destination || limits.some((l) => !l.success)) {
      await resolveLoginServices(tx);
      return null;
    }
    await lockAccount(tx, userId);
    const resolved = await resolveLoginServices(tx);
    if (
      !(await eligible(tx, userId, owner, owner.id, source === target, resolved)) ||
      (destination.id !== owner.id &&
        !(await eligible(tx, userId, destination, destination.id, source === target, resolved)))
    )
      return null;
    const previous =
      typeof options.previous === "string" && options.previous.length === 48
        ? await tx.authFlow.findFirst({
            where: {
              id: options.previous,
              source,
              identifierHash,
              expiresAt: { gt: new Date() },
            },
          })
        : null;
    const prior = previous?.tokenId
      ? await tx.magicToken.findFirst({
          where: {
            id: previous.tokenId,
            userId,
            type: "LOGIN",
            flowId: previous.id,
            used: false,
            expiresAt: { gt: new Date() },
          },
        })
      : null;
    // Switching channels retires the paired code/link. Registration intent
    // may only follow a resend to the very same method.
    const sameMethod = prior && prior.methodId === destination.id && previous?.target === target;
    if (prior && !sameMethod) {
      await tx.magicToken.updateMany({
        where: { id: prior.id, used: false },
        data: { used: true, usedAt: new Date() },
      });
    }
    const proof = await issue(
      tx,
      userId,
      destination,
      destination.id,
      "LOGIN",
      id,
      registration ?? (sameMethod ? prior.metadata : null)
    );
    await tx.authFlow.update({ where: { id }, data: { tokenId: proof.record.id } });
    const suffix =
      redirect && isSafeRedirect(redirect) ? "&redirect=" + encodeURIComponent(redirect) : "";
    const link =
      LOGIN_SERVICES[target].loginCredential === "link+code"
        ? (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000") +
          "/auth/verify?token=" +
          proof.token +
          suffix
        : "";
    return { record: proof.record, code: proof.code, link };
  });
  return { id, challenge };
}
export async function createLoginChallenge(
  identifier: string,
  redirect?: string,
  registration?: string
) {
  return (await requestLogin(identifier, redirect, registration)).challenge;
}
export async function createMagicLink(identifier: string, redirect?: string) {
  return (await createLoginChallenge(identifier, redirect))?.link ?? null;
}

async function applyRegistration(
  tx: Tx,
  user: User,
  metadata: string | null,
  emailProof: string | null
) {
  const intent = metadata ? JSON.parse(metadata) : {};
  const name = intent.registrationName
    ? RegisterHostSchema.shape.name.parse(intent.registrationName)
    : undefined;
  if (emailProof && matchesInitialAdminEmail(emailProof) && user.role !== "ADMIN") {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('initial-admin-bootstrap', 0))`;
    if (
      !(await tx.user.count({ where: { role: "ADMIN", deletedAt: null, id: { not: "system" } } }))
    ) {
      await tx.session.deleteMany({ where: { userId: user.id } });
      if (intent.initialAdminSetup) await saveInstallationLocale(intent.siteLocale, tx);
      await tx.user.update({
        where: { id: user.id },
        data: { role: "ADMIN", ...(user.role === "GUEST" && name ? { name } : {}) },
      });
      return true;
    }
  }
  if (intent.initialAdminSetup) return user.role === "ADMIN" && !!emailProof;
  if (!name || user.role !== "GUEST") return true;
  if (typeof intent.inviteId === "string") {
    await tx.$executeRaw`SELECT id FROM "HostInviteCode" WHERE id=${intent.inviteId} FOR UPDATE`;
    const invite = await tx.hostInviteCode.findUnique({ where: { id: intent.inviteId } });
    if (
      !invite?.active ||
      (invite.expiresAt && invite.expiresAt <= new Date()) ||
      (invite.maxUses !== null && invite.uses >= invite.maxUses)
    )
      return false;
    await tx.hostInviteCode.update({ where: { id: invite.id }, data: { uses: { increment: 1 } } });
  } else {
    const setting = await tx.systemConfig.findUnique({ where: { key: "open_registration" } });
    if ((setting?.value ?? process.env.OPEN_REGISTRATION) !== "true") return false;
  }
  await tx.user.update({ where: { id: user.id }, data: { role: "HOST", name } });
  return true;
}

class RollbackResult<T> extends Error {
  constructor(readonly value: T) {
    super("rollback");
  }
}

async function prove(tokenId: string, code?: string) {
  try {
    let granted = false;
    const result = await db.$transaction(async (tx) => {
      const first = await tx.magicToken.findUnique({ where: { id: tokenId } });
      if (!first || first.type !== "LOGIN" || first.originSessionId) return null;
      const { userId } = first;
      await lockAccount(tx, userId);
      const row = await tx.magicToken.findUnique({ where: { id: tokenId } });
      if (
        !row?.methodId ||
        !row.channel ||
        !row.flowId ||
        !isLoginService(row.channel) ||
        row.type !== "LOGIN" ||
        row.userId !== userId ||
        row.originSessionId
      )
        return null;
      if (code === undefined && LOGIN_SERVICES[row.channel].loginCredential !== "link+code")
        return null;
      const flow = await tx.authFlow.findFirst({
        where: { id: row.flowId, tokenId, target: row.channel, expiresAt: { gt: new Date() } },
      });
      if (
        !flow ||
        !(await eligible(
          tx,
          userId,
          { ...row, channel: row.channel },
          row.methodId,
          flow.source === flow.target
        ))
      )
        return null;
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
      if (!(await consume(tx, row, code))) return null;
      if (
        !(await applyRegistration(
          tx,
          user,
          row.metadata,
          row.channel === "email" ? row.destination : null
        ))
      )
        throw new RollbackResult(null);
      const verifiedAt = new Date();
      await tx.signInMethod.update({ where: { id: row.methodId }, data: { verifiedAt } });
      if (!user.activatedAt)
        await tx.user.update({ where: { id: userId }, data: { activatedAt: verifiedAt } });
      await tx.magicToken.updateMany({
        where: { userId, type: "LOGIN", used: false },
        data: { used: true, usedAt: verifiedAt },
      });
      if (row.destination)
        await claimable(tx, userId, [{ channel: row.channel, destination: row.destination }], true);
      const created = await newSession(tx, userId, row.methodId);
      granted = user.role !== "ADMIN" && created.user.role === "ADMIN";
      return created;
    });
    if (granted)
      void import("./notifications/system-alerts")
        .then((m) => m.dispatchSystemAlert("grant"))
        .catch(logSafe("systemAlerts"));
    return result;
  } catch (err) {
    if (err instanceof RollbackResult) return err.value;
    throw err;
  }
}
async function finish(result: Awaited<ReturnType<typeof prove>>) {
  if (!result) return false;
  await writeSessionCookie(result.session);
  const locale = await adoptLoginLocale(result.user, (await cookies()).get(LOCALE_COOKIE)?.value);
  if (locale) await writeLocaleCookie(locale);
  return true;
}
export async function consumeLoginToken(token: string) {
  if (!/^[a-f0-9]{64}$/.test(token)) return null;
  const proof = await db.magicToken.findUnique({ where: { token: hashToken(token) } });
  return proof ? prove(proof.id) : null;
}
export async function verifySignInCode(identifier: string, code: string, flowId?: string) {
  if (!/^\d{6}$/.test(code) || !flowId || !/^[a-f0-9]{48}$/.test(flowId)) return false;
  const flow = await db.authFlow.findUnique({ where: { id: flowId } });
  if (!flow?.tokenId || flow.expiresAt <= new Date()) return false;
  const value = normalizeSource(flow.source, identifier);
  if (!value || flow.identifierHash !== digest(flow.source, value)) return false;
  return finish(await prove(flow.tokenId, code));
}

import { config, services } from "./login-methods";
export async function registerHost(
  email: string,
  name: string,
  inviteCode: string,
  source = "email"
): Promise<{
  success: boolean;
  error?: string;
  flowId?: string;
  challenge?: NonNullable<Awaited<ReturnType<typeof createLoginChallenge>>>;
}> {
  const t = await getRequestTranslator();
  const value = normalizeSource(source, email);
  if (!value || !starts(source))
    return { success: false, error: t("Ui.Errors.Auth.invalidRegistration") };
  const parsed = RegisterHostSchema.pick({ name: true, inviteCode: true }).parse({
    name,
    inviteCode,
  });
  let inviteId: string | undefined;
  if (!(await isOpenRegistrationActive())) {
    const invite = await db.hostInviteCode.findFirst({
      where: {
        code: parsed.inviteCode,
        active: true,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
    });
    if (!invite || (invite.maxUses !== null && invite.uses >= invite.maxUses)) {
      return { success: false, error: t("Ui.Errors.Auth.invalidInvite") };
    }
    inviteId = invite.id;
  }
  // Existing names, roles, RSVP links and invitation usage stay unchanged until
  // the recipient proves ownership. All account states get the same response.
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended('telegram:bot-config',0))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${digest(source, value)},0))`;
    const map = await config(tx);
    if (!(await services(map)).includes(source) || !supportsDestination(map, source, value)) return;
    if (
      await tx.accountLoginIdentity.findFirst({
        where: { channel: source, destination: value, revokedAt: null },
      })
    )
      return;
    if (source === "email" || source === "sms") {
      const primary = source === "email" ? { email: value } : { phone: value };
      if (await tx.user.findUnique({ where: primary })) return;
      await tx.user.create({ data: { ...primary, role: "GUEST" } });
      return;
    }
    await tx.user.create({
      data: {
        role: "GUEST",
        methods: {
          create: {
            service: source,
            delivery: {
              create: {
                channel: source,
                destination: value,
                botId: source === "telegram" ? map.telegram_bot_id : null,
              },
            },
          },
        },
      },
    });
  });
  const { id, challenge } = await requestLogin(
    value,
    undefined,
    JSON.stringify({ registrationName: parsed.name, inviteId }),
    { source }
  );
  return { success: true, flowId: id, ...(challenge ? { challenge } : {}) };
}
