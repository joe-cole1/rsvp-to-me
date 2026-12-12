import "server-only";
import { createHmac, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@/app/generated/prisma/client";
import { db } from "@/lib/db";
import { decryptConfigStrict, encryptConfig, getConfigEncryptionSecret } from "@/lib/crypto";
import { getFreshSystemConfigMap } from "@/lib/config";
import { getTranslator } from "@/i18n/server";
import { resolveLocale, type Locale } from "@/i18n/config";
import { isEventTitlePublic } from "@/lib/event-social";
import { startDeliveryDiagnostic } from "@/lib/delivery-diagnostics";
import { recipientTiers } from "./channels";
import { legacySettings } from "./preferences";
import { hashToken } from "@/lib/hash";
import { buildReviewedProviderUrl, type ReviewedProviderInput } from "@/lib/apprise/builders";
import {
  allowedProviders,
  isCustom,
  providers,
  providerFields,
  type ProviderKey,
} from "@/lib/apprise/personal-providers";
import { verifyTelegramPrivateChatWithSignal } from "@/lib/apprise/telegram";
import { resolveAppriseConfig } from "@/lib/apprise/config";
import { sendAppriseNotificationWithSignal } from "@/lib/apprise/client";
import { createTransportContext, unconfirmed } from "./transport";
import type { AttemptOutcome, HostAlertMessage, TransportContext } from "./types";
import { rateLimit } from "@/lib/rateLimit";
import { getClientIp, isTrustedIpConfigured } from "@/lib/clientIp";

type Tx = Prisma.TransactionClient;
const active = {
  channel: "apprise",
  status: "ACTIVE",
  revokedAt: null,
  verifiedAt: { not: null },
} as const;
const skipped: AttemptOutcome = { status: "skipped", reason: "unavailable" };
const invalid = () => new Error("invalidDestination");
const reject = () => new Error("unauthorized");
const profile = (id: string) => "profile:" + id;
const organizer = (eventId: string, userId: string) => "organizer:" + eventId + ":" + userId;
export async function lockPush(tx: Tx, userId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${profile(userId)},0))`;
}
function permits(
  map: Record<string, string>,
  role: string,
  key: string | null,
  kind: string | null
) {
  return (
    key !== null &&
    allowedProviders(map, role).some((k) => k === key) &&
    kind === (isCustom(key) ? "admin_custom" : "reviewed_provider")
  );
}
export function personalUrl(provider: ProviderKey, fields: Record<string, string>) {
  if (Object.keys(fields).some((k) => !providerFields[provider].some((field) => field === k)))
    throw invalid();
  if (isCustom(provider)) {
    const raw = fields.url;
    const m =
      /^(barks|ntfys):\/\/(?:tk_[a-zA-Z0-9_-]{7,125}@)?([a-zA-Z0-9.-]+(?::\d{1,5})?)\/([a-zA-Z0-9_-]{1,128})$/.exec(
        raw
      );
    if (!m || m[1] !== provider || !URL.canParse("https://" + m[2])) throw invalid();
    return raw;
  }
  try {
    return buildReviewedProviderUrl({ ...fields, provider } as ReviewedProviderInput);
  } catch {
    throw invalid();
  }
}
async function account(tx: Tx, userId: string, eventId?: string) {
  const user = await tx.user.findFirst({
    where: { id: userId, deletionScheduledAt: null, role: { in: ["ADMIN", "HOST"] } },
    select: {
      role: true,
      id: true,
      notificationChannel: true,
      emailNotifications: true,
      smsNotifications: true,
    },
  });
  if (!user || userId === "system") throw reject();
  if (
    eventId &&
    !(await tx.event.findFirst({
      where: {
        id: eventId,
        status: { notIn: ["DELETED", "CANCELLED"] },
        OR: [{ hostId: userId }, { coHosts: { some: { userId } } }],
      },
      select: { id: true },
    }))
  )
    throw reject();
  return user;
}
export async function pushView(userId: string, eventId?: string) {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { role: true, deletionScheduledAt: true },
  });
  if (!user || user.role === "GUEST" || user.deletionScheduledAt || userId === "system")
    return null;
  const map = await getFreshSystemConfigMap();
  const allowed = allowedProviders(map, user.role);
  const api = await resolveAppriseConfig(map);
  const settingsId = eventId ? organizer(eventId, userId) : profile(userId);
  const [rows, settings] = await Promise.all([
    db.notificationConnection.findMany({
      where: {
        channel: "apprise",
        userId,
        OR: [{ status: "ACTIVE" }, { status: "PENDING", expiresAt: { gt: new Date() } }],
      },
      select: {
        id: true,
        label: true,
        destination: true,
        userId: true,
        endpointKind: true,
        providerKey: true,
        selected: true,
        status: true,
        loginIdentities: { where: { revokedAt: null }, select: { id: true }, take: 1 },
        bindings: { where: { settingsId, revokedAt: null }, select: { id: true } },
      },
    }),
    db.notificationSettings.findUnique({
      where: { id: settingsId },
      select: { appriseSelectionMode: true, revision: true },
    }),
  ]);
  if (!rows.length && (!allowed.length || api.status !== "configured")) return null;
  return {
    allowed: api.status === "configured" ? allowed : [],
    revision: settings?.revision ?? 0,
    mode: settings?.appriseSelectionMode ?? "INHERIT",
    endpoints: rows
      .filter(
        (row) => !eventId || (row.status === "ACTIVE" && allowed.some((p) => p === row.providerKey))
      )
      .map((row) => ({
        id: row.id,
        label: row.label,
        provider: row.providerKey as ProviderKey,
        pending: row.status === "PENDING",
        ...(!eventId && row.loginIdentities?.length ? { signIn: true } : {}),
        paused:
          api.status !== "configured" ||
          !permits(map, user.role, row.providerKey, row.endpointKind) ||
          !decodeEndpoint(row, api.url),
        selected:
          eventId && settings?.appriseSelectionMode === "CUSTOM"
            ? row.bindings.length > 0
            : row.selected,
      })),
  };
}

export const pushInput = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("begin"),
    provider: z.enum(providers),
    fields: z.record(z.string(), z.string().max(2048)),
    label: z
      .string()
      .trim()
      .regex(/^[\p{L}\p{N} _-]{1,40}$/u),
  }),
  z.strictObject({
    action: z.literal("verify"),
    id: z.string().max(128),
    code: z.string().regex(/^\d{8}$/),
  }),
  z.strictObject({ action: z.literal("remove"), id: z.string().max(128) }),
  z.strictObject({
    action: z.literal("select"),
    mode: z.enum(["INHERIT", "CUSTOM"]),
    ids: z.array(z.string().max(128)).max(5),
    revision: z.number().int().nonnegative(),
  }),
]);
type Input = z.infer<typeof pushInput>;
async function currentMap(tx: Tx) {
  return Object.fromEntries((await tx.systemConfig.findMany()).map((r) => [r.key, r.value]));
}
// Only called after personalUrl has validated the provider's fields. Credentials
// can rotate independently of the recipient and must not reset the target budget.
function recipientParts(provider: ProviderKey, fields: Record<string, string>): string[] {
  switch (provider) {
    case "discord":
      return [provider, fields.webhookId];
    case "pushover":
      return [provider, fields.userKey, fields.device];
    case "pushbullet":
      return [provider, fields.deviceId];
    case "slack":
      return [provider, fields.tokenA, fields.tokenB];
    case "telegram":
      return [provider, fields.chatId];
    case "ntfy":
      return ["ntfys", "ntfy.sh", fields.topic];
    case "ntfys":
    case "barks": {
      const endpoint = new URL("https://" + fields.url.slice(fields.url.indexOf("://") + 3));
      return [provider, endpoint.host, endpoint.pathname.slice(1)];
    }
  }
}
function deriveTargetKey(recipient: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(recipient, salt, 32, (error, key) => (error ? reject(error) : resolve(key)));
  });
}
async function begin(userId: string, input: Extract<Input, { action: "begin" }>, locale: Locale) {
  const urls = personalUrl(input.provider, input.fields);
  const kind = isCustom(input.provider) ? "admin_custom" : "reviewed_provider";
  const keys = ["owner:" + userId];
  if (isTrustedIpConfigured()) keys.push("ip:" + (await getClientIp()));
  for (const key of keys) {
    const digest = createHmac("sha256", getConfigEncryptionSecret())
      .update("push:v1:" + key)
      .digest("hex");
    if (!(await rateLimit("push:" + digest, 5, 3600)).success) throw new Error("rateLimited");
  }
  // Some recipient IDs are themselves sensitive (for example a Bark device key).
  // Derive a stable, installation-specific key only after cheap owner/IP checks.
  const salt = createHmac("sha256", getConfigEncryptionSecret()).update("push:target:v2").digest();
  const target = await deriveTargetKey(
    JSON.stringify(recipientParts(input.provider, input.fields)),
    salt
  );
  if (!(await rateLimit("push:target:" + target.toString("hex"), 5, 3600)).success)
    throw new Error("rateLimited");
  const code = randomInt(10000000, 100000000).toString();
  const id = await db.$transaction(async (tx) => {
    await lockPush(tx, userId);
    const user = await account(tx, userId);
    const map = await currentMap(tx);
    const api = await resolveAppriseConfig(map);
    if (api.status !== "configured" || !permits(map, user.role, input.provider, kind))
      throw reject();
    const now = new Date();
    await tx.notificationConnection.deleteMany({
      where: { userId, channel: "apprise", status: "PENDING", expiresAt: { lte: now } },
    });
    if (
      (await tx.notificationConnection.count({ where: { userId, ...active } })) >= 5 ||
      (await tx.notificationConnection.count({
        where: { userId, channel: "apprise", status: "PENDING" },
      })) >= 3 ||
      (await tx.notificationChallenge.findFirst({
        where: { userId, channel: "apprise", createdAt: { gt: new Date(Date.now() - 60000) } },
      }))
    )
      throw new Error("rateLimited");
    const expiresAt = new Date(Date.now() + 900000);
    const row = await tx.notificationConnection.create({
      data: {
        userId,
        channel: "apprise",
        providerKey: input.provider,
        endpointKind: kind,
        label: input.label,
        verifiedAt: null,
        status: "PENDING",
        expiresAt,
        destination: encryptConfig(
          JSON.stringify({ userId, provider: input.provider, server: api.url, urls })
        ),
      },
    });
    await tx.notificationChallenge.create({
      data: {
        userId,
        channel: "apprise",
        pendingConnectionId: row.id,
        expiresAt,
        secretHash: hashToken(code),
      },
    });
    return row.id;
  });
  const t = await getTranslator(locale);
  const outcome = await submitPush(
    { userId, id, generation: 1, locale },
    createTransportContext(),
    { body: t("Notifications.verificationBody", { code }), fields: input.fields }
  );
  if (outcome.status === "failed" || outcome.status === "skipped") {
    await db.notificationConnection.deleteMany({ where: { id, userId, status: "PENDING" } });
    throw new Error("verificationUnavailable");
  }
}
export async function removePush(tx: Tx, userId: string, id?: string) {
  const where = { userId, channel: "apprise", id };
  await tx.notificationBinding.updateMany({
    where: { connection: where, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  await tx.notificationConnection.deleteMany({ where });
}
export async function changePush(userId: string, input: Input, locale: Locale, eventId?: string) {
  if (eventId && input.action !== "select") throw reject();
  if (input.action === "begin") return begin(userId, input, locale);
  const ok = await db.$transaction(async (tx) => {
    await lockPush(tx, userId);
    const user = await account(tx, userId, eventId);
    if (input.action === "remove") {
      // Interactive removal must go through the session-bound identity check
      // first. The DB trigger still handles lifecycle and generation changes.
      if (
        await tx.accountLoginIdentity.findFirst({
          where: { connectionId: input.id, revokedAt: null, method: { userId, revokedAt: null } },
        })
      )
        return false;
      await removePush(tx, userId, input.id);
      return true;
    }
    const map = await currentMap(tx);
    if (input.action === "verify") {
      const row = await tx.notificationConnection.findFirst({
        where: {
          id: input.id,
          userId,
          channel: "apprise",
          status: "PENDING",
          expiresAt: { gt: new Date() },
        },
        include: {
          challenges: {
            where: { usedAt: null, attempts: { lt: 5 }, expiresAt: { gt: new Date() }, userId },
          },
        },
      });
      const challenge = row?.challenges[0];
      if (!row || !challenge || !permits(map, user.role, row.providerKey, row.endpointKind))
        return false;
      const api = await resolveAppriseConfig(map);
      if (api.status !== "configured" || !decodeEndpoint(row, api.url)) return false;
      await tx.notificationChallenge.update({
        where: { id: challenge.id },
        data: { attempts: { increment: 1 } },
      });
      if (!timingSafeEqual(Buffer.from(challenge.secretHash), Buffer.from(hashToken(input.code))))
        return false;
      if ((await tx.notificationConnection.count({ where: { userId, ...active } })) >= 5)
        throw new Error("rateLimited");
      await tx.notificationChallenge.update({
        where: { id: challenge.id },
        data: { usedAt: new Date() },
      });
      await tx.notificationConnection.update({
        where: { id: row.id },
        data: { status: "ACTIVE", verifiedAt: new Date(), expiresAt: null, selected: false },
      });
      return true;
    }
    const settingsId = eventId ? organizer(eventId, userId) : profile(userId);
    if (eventId)
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${settingsId},0))`;
    const rows = await tx.notificationConnection.findMany({
      where: { userId, ...active, id: { in: input.ids } },
    });
    if (
      rows.length !== input.ids.length ||
      rows.some((r) => !permits(map, user.role, r.providerKey, r.endpointKind))
    )
      throw reject();
    const api = await resolveAppriseConfig(map);
    if (rows.some((r) => api.status !== "configured" || !decodeEndpoint(r, api.url)))
      throw reject();
    const event = eventId ? await tx.event.findUniqueOrThrow({ where: { id: eventId } }) : null;
    const existing = await tx.notificationSettings.findUnique({ where: { id: settingsId } });
    if ((existing?.revision ?? 0) !== input.revision) throw new Error("settingsChanged");
    const mode = eventId ? input.mode : "INHERIT";
    const legacyChannels = event
      ? [...(event.hostAlertEmail ? ["email"] : []), ...(event.hostAlertSms ? ["sms"] : [])]
      : [];
    const baseline = legacySettings(user);
    await tx.notificationSettings.upsert({
      where: { id: settingsId },
      create: {
        id: settingsId,
        userId,
        eventId,
        ...(!event
          ? { channels: baseline.channels, blockedChannels: baseline.blockedChannels }
          : {}),
        legacyChannels,
        appriseSelectionMode: mode,
        revision: 1,
      },
      update: { revision: { increment: 1 }, appriseSelectionMode: mode },
    });
    if (!eventId) {
      await tx.notificationConnection.updateMany({
        where: { userId, ...active, providerKey: { in: allowedProviders(map, user.role) } },
        data: { selected: false },
      });
      await tx.notificationConnection.updateMany({
        where: { userId, ...active, id: { in: input.ids } },
        data: { selected: true },
      });
    } else {
      await tx.notificationBinding.deleteMany({ where: { settingsId, channel: "apprise" } });
      if (mode === "CUSTOM")
        for (const row of rows)
          await tx.notificationBinding.create({
            data: {
              settingsId,
              channel: "apprise",
              connectionId: row.id,
              connectionGeneration: row.generation,
              verifiedAt: row.verifiedAt!,
            },
          });
    }
    return true;
  });
  if (!ok) throw new Error("invalidProof");
}
function decodeEndpoint(
  row: { destination: string; userId: string; providerKey: string | null },
  server: string
) {
  try {
    const secret = JSON.parse(decryptConfigStrict(row.destination));
    if (
      secret.userId === row.userId &&
      secret.provider === row.providerKey &&
      secret.server === server &&
      typeof secret.urls === "string"
    )
      return secret.urls as string;
  } catch {}
  return null;
}
type Target = {
  userId: string;
  id: string;
  generation: number;
  locale: Locale;
  eventId?: string;
  message?: HostAlertMessage;
};
async function submitPush(
  target: Target,
  context: TransportContext,
  verify?: { body: string; fields: Record<string, string> }
) {
  const { userId, eventId, id, generation, locale, message } = target;
  const t = await getTranslator(locale);
  const finish = startDeliveryDiagnostic("apprise", verify ? "verification" : "event", "apprise");
  const result = await context.run<AttemptOutcome>(async (signal) => {
    // Recheck after provider validation as well as on admission to the queue.
    const validate = !!(verify?.fields.device || verify?.fields.botToken);
    for (let pass = 0; ; pass++) {
      const [map, row, event, settings] = await Promise.all([
        getFreshSystemConfigMap(),
        db.notificationConnection.findFirst({
          where: {
            id,
            userId,
            generation,
            channel: "apprise",
            revokedAt: null,
            user: { deletionScheduledAt: null },
            ...(verify
              ? {
                  status: "PENDING",
                  expiresAt: { gt: new Date() },
                  challenges: {
                    some: {
                      userId,
                      usedAt: null,
                      attempts: { lt: 5 },
                      expiresAt: { gt: new Date() },
                    },
                  },
                }
              : { ...active }),
          },
          include: {
            user: { select: { role: true } },
            bindings: {
              where: {
                settingsId: eventId ? organizer(eventId, userId) : "",
                revokedAt: null,
                channel: "apprise",
                connectionGeneration: generation,
              },
            },
          },
        }),
        eventId
          ? db.event.findFirst({
              where: {
                id: eventId,
                rsvpEnabled: true,
                status: { notIn: ["CANCELLED", "DELETED"] },
                OR: [{ hostId: userId }, { coHosts: { some: { userId } } }],
              },
              select: {
                title: true,
                hostAlertEmail: true,
                hostAlertSms: true,
                visibility: true,
                passwordHash: true,
                status: true,
              },
            })
          : null,
        eventId
          ? db.notificationSettings.findUnique({ where: { id: organizer(eventId, userId) } })
          : null,
      ]);
      if (!row || !permits(map, row.user.role, row.providerKey, row.endpointKind)) return skipped;
      const api = await resolveAppriseConfig(map);
      if (api.status !== "configured") return skipped;
      const urls = decodeEndpoint(row, api.url);
      if (!urls) return skipped;
      if (validate && pass === 0) {
        if (signal.aborted) return skipped;
        if (verify?.fields.device) {
          const { apiToken, userKey, device } = verify.fields;
          const response = await fetch("https://api.pushover.net/1/users/validate.json", {
            method: "POST",
            redirect: "error",
            body: new URLSearchParams({ token: apiToken, user: userKey }),
            signal,
          });
          if (!response.ok) return skipped;
          const data = await response.json();
          if (data.status !== 1 || !Array.isArray(data.devices) || !data.devices.includes(device))
            return skipped;
        }
        if (
          verify?.fields.botToken &&
          !(
            await verifyTelegramPrivateChatWithSignal(
              verify.fields.botToken,
              verify.fields.chatId,
              signal
            )
          ).ok
        )
          return skipped;

        continue;
      }
      let body = verify?.body;
      if (!verify) {
        if (!event || !message || !(event.hostAlertEmail || event.hostAlertSms)) return skipped;
        if (settings?.appriseSelectionMode === "CUSTOM" ? !row.bindings.length : !row.selected)
          return skipped;
        const info = message.options;
        const title = event.passwordHash === null && isEventTitlePublic(event);
        const counts = title
          ? t("Telegram.counts", {
              status: t(`Telegram.status.${info.status}`),
              plusStr: "",
              going: info.goingCount,
              maybe: info.maybeCount,
              no: info.noCount,
            })
          : "";
        body =
          (title ? event.title + "\n" + counts : t("Ui.Notifications.privateAlert")) +
          "\n" +
          (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000") +
          "/dashboard";
      }
      if (!body || signal.aborted) return skipped;
      return sendAppriseNotificationWithSignal(api, { urls, body, format: "text" }, signal);
    }
  }, unconfirmed);
  finish([result]);
  return result;
}
export async function deliverPush(
  eventId: string,
  message: HostAlertMessage,
  organizers: { id: string; locale: Locale }[],
  context: TransportContext
) {
  const rows = await db.notificationConnection.findMany({
    where: {
      ...active,
      userId: { in: organizers.map((u) => u.id) },
      OR: [{ selected: true }, { bindings: { some: { revokedAt: null, settings: { eventId } } } }],
    },
    select: { id: true, generation: true, userId: true },
  });
  return Promise.all(
    rows.map((r) =>
      submitPush(
        {
          ...r,
          eventId,
          message,
          locale: resolveLocale(organizers.find((u) => u.id === r.userId)?.locale),
        },
        context
      )
    )
  );
}

export async function loginEndpoint(
  userId: string,
  id: string,
  generation: number,
  providerKey: string
) {
  const map = await getFreshSystemConfigMap();
  if (
    map.personal_login === "false" ||
    recipientTiers[providerKey as keyof typeof recipientTiers] !== "private"
  )
    return null;
  const row = await db.notificationConnection.findFirst({
    where: { ...active, userId, id, generation, providerKey, user: { deletedAt: null } },
    include: { user: { select: { role: true } } },
  });
  if (!row || !permits(map, row.user.role, providerKey, row.endpointKind)) return null;
  const api = await resolveAppriseConfig(map);
  if (api.status !== "configured") return null;
  const urls = decodeEndpoint(row, api.url);
  return urls ? { api, urls } : null;
}
