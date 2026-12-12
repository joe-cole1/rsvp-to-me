import "server-only";
import type { Prisma, AccountLoginIdentity, MagicToken } from "@/app/generated/prisma/client";
import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { getConfigEncryptionSecret } from "./crypto";
import { db } from "./db";
import { hashToken } from "./hash";
import {
  LOGIN_SERVICES,
  loginServices,
  isLoginService,
  normalizeDestination,
  type LoginService,
} from "./notifications/channels";
import { TELEGRAM_PRIVATE_CHAT_ID_PATTERN } from "./apprise/builders";
import { allowedProviders } from "./apprise/personal-providers";
import { gatewayConfig, smsProvider } from "./apprise/gateways";
import { resolveFreshTelegramAndAppriseConfig } from "./apprise/telegram";
import { RegisterHostSchema } from "./schemas";
import { SESSION_TTL } from "./session";

export type Tx = Prisma.TransactionClient;
export type Binding = Pick<
  AccountLoginIdentity,
  "channel" | "botId" | "destination" | "connectionId" | "connectionGeneration"
>;
export const recentMs = 900000;
export function normalizeSource(source: string, value: string) {
  if (
    !isLoginService(source) ||
    !LOGIN_SERVICES[source].selfStarting ||
    typeof value !== "string" ||
    value.length > 150
  )
    return null;
  const dest = normalizeDestination(source, value);
  if (source === "telegram") return TELEGRAM_PRIVATE_CHAT_ID_PATTERN.test(dest) ? dest : null;
  if (source === "email")
    return RegisterHostSchema.shape.email.safeParse(dest).success ? dest : null;
  return (source === "signal" ? /^\+[1-9]\d{6,14}$/ : /^\+?\d{7,15}$/).test(dest) ? dest : null;
}
export function provider(service: string) {
  return service === "personal_telegram" ? "telegram" : service;
}
export async function config(tx: Tx = db) {
  return Object.fromEntries((await tx.systemConfig.findMany()).map((c) => [c.key, c.value]));
}
export async function services(map?: Record<string, string>, role = "ADMIN") {
  const settings = map ?? (await config());
  const { telegramConfig, appriseConfig } = await resolveFreshTelegramAndAppriseConfig(settings);
  const personal = allowedProviders(settings, role);
  const sms =
    settings.sms_enabled !== "false" &&
    (smsProvider(settings) === "apprise"
      ? !!(await gatewayConfig("sms", settings))
      : !!(
          (settings.twilio_account_sid || process.env.TWILIO_ACCOUNT_SID) &&
          (settings.twilio_auth_token || process.env.TWILIO_AUTH_TOKEN) &&
          (settings.twilio_phone_number || process.env.TWILIO_PHONE_NUMBER)
        ));
  const signal =
    settings.signal_enabled !== "false" &&
    settings.signal_login !== "false" &&
    !!(await gatewayConfig("signal", settings));
  return loginServices.filter((s) => {
    if (s === "email") return true;
    if (s === "sms") return sms;
    if (s === "signal") return signal;
    if (s === "telegram")
      return (
        settings.telegram_login !== "false" &&
        telegramConfig.status === "configured" &&
        appriseConfig.status === "configured"
      );
    return (
      settings.personal_login !== "false" &&
      appriseConfig.status === "configured" &&
      personal.some((p) => p === provider(s))
    );
  });
}
export function digest(...data: string[]) {
  return createHmac("sha256", getConfigEncryptionSecret())
    .update(JSON.stringify(["auth:v3", ...data]))
    .digest("hex");
}
export function budget(channel: string, dest: string) {
  return isLoginService(channel) && LOGIN_SERVICES[channel].phoneBudgetGroup
    ? "phone:" + dest.replace(/^\+/, "")
    : channel + ":" + dest;
}
export function binding(row: Binding): Binding {
  const { channel, destination, botId, connectionId, connectionGeneration } = row;
  return { channel, destination, botId, connectionId, connectionGeneration };
}
export async function eligible(
  tx: Tx,
  userId: string,
  target: Binding,
  methodId: string | null,
  allowPending = false
) {
  const { channel, destination, botId, connectionId, connectionGeneration } = target;
  if (!isLoginService(channel) || LOGIN_SERVICES[channel].recipientTier !== "private") return false;
  const user = await tx.user.findFirst({ where: { id: userId, deletedAt: null } });
  if (!user || user.id === "system") return false;
  if (
    methodId &&
    !(await tx.signInMethod.findFirst({
      where: {
        id: methodId,
        userId,
        service: channel,
        revokedAt: null,
        ...(!allowPending ? { verifiedAt: { not: null } } : {}),
        delivery: { ...binding(target), revokedAt: null },
      },
    }))
  )
    return false;
  if (channel === "email" || channel === "sms")
    return (
      !!destination &&
      (channel !== "sms" ||
        (await tx.systemConfig.findUnique({ where: { key: "sms_enabled" } }))?.value !== "false") &&
      (!methodId || destination === (channel === "email" ? user.email : user.phone))
    );
  const map = await config(tx);
  if (!(await services(map, user.role)).includes(channel)) return false;
  if (channel === "telegram") return !!botId && botId === map.telegram_bot_id;
  if (channel === "signal") return !!destination;
  return (
    !!connectionId &&
    !!connectionGeneration &&
    !!(await tx.notificationConnection.findFirst({
      where: {
        id: connectionId,
        userId,
        generation: connectionGeneration,
        channel: "apprise",
        providerKey: provider(channel),
        endpointKind: channel === "barks" ? "admin_custom" : "reviewed_provider",
        status: "ACTIVE",
        verifiedAt: { not: null },
        revokedAt: null,
      },
    }))
  );
}
export async function lockAccount(tx: Tx, userId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended('telegram:bot-config',0))`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"profile:" + userId},0))`;
  await tx.$executeRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
}
export async function issue(
  tx: Tx,
  userId: string,
  target: Binding,
  methodId: string | null,
  type: MagicToken["type"],
  flowId: string,
  metadata: string | null,
  originSessionId: string | null = null
) {
  const code = randomInt(1000000).toString().padStart(6, "0");
  const token = randomBytes(32).toString("hex");
  const now = new Date();
  await tx.magicToken.updateMany({
    where: {
      userId,
      type,
      used: false,
      originSessionId,
      ...(type === "LOGIN" ? { methodId } : {}),
    },
    data: { used: true, usedAt: now },
  });
  const record = await tx.magicToken.create({
    data: {
      ...binding(target),
      methodId,
      flowId,
      originSessionId,
      userId,
      type,
      token: hashToken(token),
      metadata,
      codeHash: digest(type, flowId, code),
      expiresAt: new Date(now.getTime() + recentMs),
    },
  });
  return { record, code, token };
}
// Account lock comes first. Destination lock also covers concurrent cross-service attempts.
export async function consume(tx: Tx, row: MagicToken, code?: string) {
  if (row.used || !row.flowId || row.expiresAt <= new Date() || row.codeAttempts >= 5) return false;
  const now = new Date();
  if (code !== undefined) {
    if (!row.codeHash || !row.channel) return false;
    const keys = [
      digest("account", row.userId),
      digest("target", budget(row.channel, row.destination ?? row.connectionId ?? "")),
    ];
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${keys[1]},0))`;
    const counters = await tx.authFailure.findMany({ where: { key: { in: keys } } });
    const recent = (key: string) =>
      counters
        .find((c) => c.key === key)
        ?.failures.filter((at) => at.getTime() > now.getTime() - 86400000) ?? [];
    if (
      keys.some(
        (k) =>
          recent(k).length >= 30 ||
          recent(k).filter((time) => time.getTime() > now.getTime() - 600000).length >= 10
      ) ||
      counters.some((c) => c.key === keys[0] && c.consecutive >= 100)
    )
      return false;
    const expected = Buffer.from(row.codeHash, "hex"),
      actual = Buffer.from(digest(row.type, row.flowId, code), "hex");
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      for (const key of keys) {
        const failures = [...recent(key), now];
        await tx.authFailure.upsert({
          where: { key },
          create: { key, failures, consecutive: 1 },
          update: { failures, consecutive: { increment: 1 }, updatedAt: now },
        });
      }
      await tx.magicToken.update({
        where: { id: row.id },
        data: {
          codeAttempts: { increment: 1 },
          ...(row.codeAttempts >= 4 ? { used: true, usedAt: now } : {}),
        },
      });
      return false;
    }
  }
  const result = await tx.magicToken.updateMany({
    where: { id: row.id, used: false, expiresAt: { gt: new Date() } },
    data: { used: true, usedAt: now },
  });
  if (!result.count) return false;
  await tx.authFailure.updateMany({
    where: { key: digest("account", row.userId) },
    data: { consecutive: 0 },
  });
  return true;
}
export async function newSession(
  tx: Tx,
  userId: string,
  methodId: string,
  authenticatedAt = new Date()
) {
  const id = randomBytes(32).toString("hex");
  const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
  await tx.session.create({
    data: {
      id,
      token: id,
      userId,
      methodId,
      authenticatedAt,
      expiresAt: new Date(Date.now() + SESSION_TTL * 1000),
    },
  });
  return {
    user,
    session: { sessionId: id, userId, email: user.email ?? user.phone ?? "", role: user.role },
  };
}
export function starts(service: string): service is LoginService {
  return isLoginService(service) && LOGIN_SERVICES[service].selfStarting;
}
