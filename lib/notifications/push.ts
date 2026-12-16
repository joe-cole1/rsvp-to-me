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
import {
  assertSharedPayloadSafe,
  getChannelDescriptor,
  getRecipientTier,
  projectAppriseTierPayload,
  type NotificationOperation,
  type RecipientTier,
} from "./channels";
import { defaultSettings, resolvePreference, type Category, type Settings } from "./preferences";
import { logger } from "@/lib/logger";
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
import type {
  AttemptOutcome,
  HostAlertMessage,
  NotificationAdapter,
  NotificationMessage,
  TransportContext,
} from "./types";
import { rateLimit } from "@/lib/rateLimit";
import { getClientIp, isTrustedIpConfigured } from "@/lib/clientIp";

type Tx = Prisma.TransactionClient;
export type PushScope =
  { kind: "profile" } | { kind: "organizer"; eventId: string } | { kind: "rsvp"; rsvpId: string };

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
const rsvpScopeId = (rsvpId: string) => "rsvp:" + rsvpId;

function resolveScope(scope?: string | PushScope): PushScope {
  if (!scope) return { kind: "profile" };
  if (typeof scope === "string") return { kind: "organizer", eventId: scope };
  return scope;
}

function scopeSettingsId(scope: PushScope, userId: string): string {
  switch (scope.kind) {
    case "profile":
      return profile(userId);
    case "organizer":
      return organizer(scope.eventId, userId);
    case "rsvp":
      return rsvpScopeId(scope.rsvpId);
  }
}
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
async function account(tx: Tx, userId: string, scope: PushScope = { kind: "profile" }) {
  const user = await tx.user.findFirst({
    where: {
      id: userId,
      deletedAt: null,
      deletionScheduledAt: null,
      role: { in: ["ADMIN", "HOST", "GUEST"] },
    },
    select: {
      role: true,
      id: true,
    },
  });
  if (!user || userId === "system") throw reject();
  if (
    scope.kind === "organizer" &&
    !(await tx.event.findFirst({
      where: {
        id: scope.eventId,
        status: { notIn: ["DELETED", "CANCELLED"] },
        OR: [{ hostId: userId }, { coHosts: { some: { userId } } }],
      },
      select: { id: true },
    }))
  )
    throw reject();
  if (
    scope.kind === "rsvp" &&
    !(await tx.rSVP.findFirst({
      where: {
        id: scope.rsvpId,
        userId,
        event: { rsvpEnabled: true, status: { notIn: ["DELETED", "CANCELLED"] } },
      },
      select: { id: true },
    }))
  )
    throw reject();
  return user;
}
export async function pushView(userId: string, targetScope?: string | PushScope) {
  const scope = resolveScope(targetScope);
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { role: true, deletedAt: true, deletionScheduledAt: true },
  });
  if (!user || user.deletedAt || user.deletionScheduledAt || userId === "system") return null;
  const map = await getFreshSystemConfigMap();
  const allowed = allowedProviders(map, user.role);
  const api = await resolveAppriseConfig(map);
  const settingsId = scopeSettingsId(scope, userId);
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
  const isEventScope = scope.kind !== "profile";
  return {
    allowed: api.status === "configured" ? allowed : [],
    revision: settings?.revision ?? 0,
    mode: settings?.appriseSelectionMode ?? "INHERIT",
    endpoints: rows
      .filter(
        (row) =>
          !isEventScope || (row.status === "ACTIVE" && allowed.some((p) => p === row.providerKey))
      )
      .map((row) => ({
        id: row.id,
        label: row.label,
        provider: row.providerKey as ProviderKey,
        tier: getRecipientTier(row.providerKey),
        pending: row.status === "PENDING",
        ...(!isEventScope && row.loginIdentities?.length ? { signIn: true } : {}),
        paused:
          api.status !== "configured" ||
          !permits(map, user.role, row.providerKey, row.endpointKind) ||
          !decodeEndpoint(row, api.url),
        selected:
          isEventScope && settings?.appriseSelectionMode === "CUSTOM"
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
export async function changePush(
  userId: string,
  input: Input,
  locale: Locale,
  targetScope?: string | PushScope
) {
  const scope = resolveScope(targetScope);
  if (scope.kind !== "profile" && input.action !== "select") throw reject();
  if (input.action === "begin") return begin(userId, input, locale);
  const ok = await db.$transaction(async (tx) => {
    await lockPush(tx, userId);
    const user = await account(tx, userId, scope);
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
    const settingsId = scopeSettingsId(scope, userId);
    if (scope.kind !== "profile")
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
    const event =
      scope.kind === "organizer"
        ? await tx.event.findUniqueOrThrow({ where: { id: scope.eventId } })
        : null;
    const existing = await tx.notificationSettings.findUnique({ where: { id: settingsId } });
    if ((existing?.revision ?? 0) !== input.revision) throw new Error("settingsChanged");
    const mode = scope.kind !== "profile" ? input.mode : "INHERIT";
    const legacyChannels = event && event.hostAlertsEnabled ? ["email"] : [];
    const baseline = defaultSettings();
    await tx.notificationSettings.upsert({
      where: { id: settingsId },
      create: {
        id: settingsId,
        userId: scope.kind === "rsvp" ? null : userId,
        rsvpId: scope.kind === "rsvp" ? scope.rsvpId : null,
        eventId: scope.kind === "organizer" ? scope.eventId : null,
        ...(scope.kind === "profile"
          ? { channels: baseline.channels, blockedChannels: baseline.blockedChannels }
          : {}),
        legacyChannels,
        appriseSelectionMode: mode,
        revision: 1,
      },
      update: { revision: { increment: 1 }, appriseSelectionMode: mode },
    });
    if (scope.kind === "profile") {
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
            user: { deletedAt: null, deletionScheduledAt: null },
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
                hostAlertsEnabled: true,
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
        if (!event || !message || !event.hostAlertsEnabled) return skipped;
        if (settings?.appriseSelectionMode === "CUSTOM" ? !row.bindings.length : !row.selected)
          return skipped;
        const info = message.options;
        const isPublicTitle = event.passwordHash === null && isEventTitlePublic(event);
        const counts = t("Telegram.counts", {
          status: t(`Telegram.status.${info.status}`),
          plusStr: "",
          going: info.goingCount,
          maybe: info.maybeCount,
          no: info.noCount,
        });
        const privateAlertText = t("Ui.Notifications.privateAlert");
        const dashboardUrl =
          (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000") + "/dashboard";
        body =
          (isPublicTitle ? event.title + "\n" + counts : privateAlertText) + "\n" + dashboardUrl;
        const trimmedNote = info.note?.trim();
        const truncatedNote =
          trimmedNote && trimmedNote.length > 60 ? `${trimmedNote.slice(0, 60)}…` : undefined;
        const safe = assertSharedPayloadSafe(body, {
          isPublicTitle,
          expectedDashboardUrl: dashboardUrl,
          eventTitle: event.title,
          eventSlug: info.eventSlug,
          guestName: info.guestName,
          guestNote: trimmedNote,
          rsvpStatusCounts: counts,
          extraFragments: truncatedNote
            ? [{ violation: "guest_note", value: truncatedNote }]
            : undefined,
          allowedBoilerplate: isPublicTitle ? undefined : [privateAlertText],
        });
        if (!safe.ok) {
          logger.warn("notifications.shared_privacy_blocked", { violation: safe.violation });
          return skipped;
        }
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

type LiveEventPrivacy = {
  id: string;
  title: string;
  slug: string;
  visibility: "PUBLIC" | "UNLISTED" | "PRIVATE";
  passwordHash: string | null;
  status: "DRAFT" | "PUBLISHED" | "CANCELLED" | "DELETED";
  rsvpEnabled: boolean;
  startAt: Date;
  hostAlertsEnabled: boolean;
};

function messageCategory(message: NotificationMessage): Category | null {
  switch (message.kind) {
    case "host_alert":
      return "host_alerts";
    case "confirmation":
    case "approval":
      return "confirmations";
    case "event_update":
      return message.operation === "reminders" ? "reminders" : "updates";
    case "connection_verification":
      return null;
  }
}

export async function renderPersonalAppriseBody(
  message: NotificationMessage,
  locale: Locale,
  tier: RecipientTier,
  liveEvent: LiveEventPrivacy
): Promise<{ body: string } | null> {
  const t = await getTranslator(locale);
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
  const dashboardUrl = `${appUrl}/dashboard`;
  const isPublicTitle = liveEvent.passwordHash === null && isEventTitlePublic(liveEvent);

  let body = "";
  let guestName: string | null = null;
  let guestNote: string | null = null;
  let updateBody: string | null = null;
  let rsvpStatusCounts: string | null = null;
  let editToken: string | null = null;
  const extraFragments: {
    violation: "guest_note" | "update_body";
    value: string | null | undefined;
  }[] = [];
  let allowedBoilerplate: string[] | undefined;

  if (message.kind === "host_alert") {
    const info = message.options;
    const statusLabel = t(`Telegram.status.${info.status}`);
    const plusStr = info.plusOneCount > 0 ? ` +${info.plusOneCount}` : "";
    const trimmedNote = info.note?.trim();
    const truncatedNote = trimmedNote
      ? `${trimmedNote.slice(0, 60)}${trimmedNote.length > 60 ? "…" : ""}`
      : "";
    const rawNote = truncatedNote ? ` "${truncatedNote}"` : "";
    const rawCounts = t("Telegram.counts", {
      status: statusLabel,
      plusStr,
      going: info.goingCount,
      maybe: info.maybeCount,
      no: info.noCount,
    });
    guestName = info.guestName;
    guestNote = trimmedNote ?? null;
    if (truncatedNote && truncatedNote !== trimmedNote) {
      extraFragments.push({ violation: "guest_note", value: truncatedNote });
    }
    rsvpStatusCounts = rawCounts;

    const projected = projectAppriseTierPayload(
      tier,
      "host_alerts",
      {
        event_title: liveEvent.title,
        event_slug: liveEvent.slug,
        guest_name: info.guestName,
        guest_note: rawNote,
        rsvp_status_counts: rawCounts,
        dashboard_link: dashboardUrl,
      },
      isPublicTitle
    );
    if (tier === "shared") {
      const privateAlertText = t("Ui.Notifications.privateAlert");
      if (!(projected.event_title && projected.rsvp_status_counts)) {
        allowedBoilerplate = [privateAlertText];
      }
      body =
        (projected.event_title && projected.rsvp_status_counts
          ? `${projected.event_title}\n${projected.rsvp_status_counts}`
          : privateAlertText) +
        "\n" +
        (projected.dashboard_link ?? dashboardUrl);
    } else {
      body =
        t("Telegram.hostAlert", {
          guestName: projected.guest_name ?? "",
          eventTitle: projected.event_title ?? "",
          note: projected.guest_note ?? "",
          counts: projected.rsvp_status_counts ?? "",
          guestListUrl: projected.event_slug ? `${appUrl}/e/${projected.event_slug}#guests` : "",
        }) + (projected.dashboard_link ? `\n${projected.dashboard_link}` : "");
    }
  } else if (message.kind === "confirmation") {
    const info = message.options;
    guestName = info.guestName;
    editToken = info.editToken;
    const projected = projectAppriseTierPayload(
      tier,
      "confirmation",
      {
        event_title: liveEvent.title,
        event_slug: liveEvent.slug,
        guest_name: info.guestName,
        private_rsvp_link: `${appUrl}/e/${liveEvent.slug}/rsvp?token=${info.editToken}`,
        manage_notifications_link: `${appUrl}/e/${liveEvent.slug}/notifications?token=${info.editToken}`,
        dashboard_link: dashboardUrl,
      },
      isPublicTitle
    );
    if (tier === "shared") {
      allowedBoilerplate = projected.event_title
        ? t("Notifications.sharedConfirmationTitle", { eventTitle: "\u0000" }).split("\u0000")
        : [t("Notifications.sharedConfirmationPrivate")];
      body =
        (projected.event_title
          ? t("Notifications.sharedConfirmationTitle", { eventTitle: projected.event_title })
          : t("Notifications.sharedConfirmationPrivate")) +
        "\n" +
        (projected.dashboard_link ?? dashboardUrl);
    } else {
      const base = t("Telegram.confirmation", {
        guestName: projected.guest_name ?? "",
        eventTitle: projected.event_title ?? "",
        editUrl: projected.private_rsvp_link ?? "",
      });
      const manageLine = projected.manage_notifications_link
        ? `\n${t("Ui.Notifications.manageEvent")}: ${projected.manage_notifications_link}`
        : "";
      body = `${base}${manageLine}`;
    }
  } else if (message.kind === "approval") {
    const info = message.options;
    guestName = info.guestName;
    updateBody = info.message ?? null;
    const projected = projectAppriseTierPayload(
      tier,
      "approval",
      {
        event_title: liveEvent.title,
        event_slug: liveEvent.slug,
        guest_name: info.guestName,
        update_body: info.message ?? "",
        dashboard_link: dashboardUrl,
      },
      isPublicTitle
    );
    if (tier === "shared") {
      allowedBoilerplate = projected.event_title
        ? t("Notifications.sharedApprovalTitle", { eventTitle: "\u0000" }).split("\u0000")
        : [t("Notifications.sharedApprovalPrivate")];
      body =
        (projected.event_title
          ? t("Notifications.sharedApprovalTitle", { eventTitle: projected.event_title })
          : t("Notifications.sharedApprovalPrivate")) +
        "\n" +
        (projected.dashboard_link ?? dashboardUrl);
    } else {
      const decision = t(info.approved ? "Telegram.approved" : "Telegram.declined");
      const msgStr = projected.update_body
        ? t("Telegram.hostMessage", { message: projected.update_body })
        : "";
      body = t("Telegram.approval", {
        eventTitle: projected.event_title ?? "",
        guestName: projected.guest_name ?? "",
        decision,
        message: msgStr,
      });
    }
  } else if (message.kind === "event_update") {
    const op: Extract<NotificationOperation, "updates" | "reminders"> =
      message.operation === "reminders" ? "reminders" : "updates";
    updateBody = message.smsBody ?? message.body;
    if (message.smsBody && message.body !== message.smsBody) {
      extraFragments.push({ violation: "update_body", value: message.body });
    }
    const projected = projectAppriseTierPayload(
      tier,
      op,
      {
        event_title: liveEvent.title,
        event_slug: liveEvent.slug,
        update_body: updateBody,
        dashboard_link: dashboardUrl,
      },
      isPublicTitle
    );
    if (tier === "shared") {
      const key =
        op === "reminders"
          ? projected.event_title
            ? "Notifications.sharedReminderTitle"
            : "Notifications.sharedReminderPrivate"
          : projected.event_title
            ? "Notifications.sharedUpdateTitle"
            : "Notifications.sharedUpdatePrivate";
      allowedBoilerplate = projected.event_title
        ? t(key, { eventTitle: "\u0000" }).split("\u0000")
        : [t(key)];
      body =
        (projected.event_title ? t(key, { eventTitle: projected.event_title }) : t(key)) +
        "\n" +
        (projected.dashboard_link ?? dashboardUrl);
    } else {
      body = t("Telegram.blast", {
        eventTitle: projected.event_title ?? "",
        message: projected.update_body ?? "",
        eventUrl: projected.event_slug ? `${appUrl}/e/${projected.event_slug}` : "",
      });
    }
  } else {
    return null;
  }

  if (tier === "shared") {
    const safe = assertSharedPayloadSafe(body, {
      isPublicTitle,
      expectedDashboardUrl: dashboardUrl,
      eventTitle: liveEvent.title,
      eventSlug: liveEvent.slug,
      guestName,
      guestNote,
      updateBody,
      rsvpStatusCounts,
      editToken,
      extraFragments,
      allowedBoilerplate,
    });
    if (!safe.ok) {
      logger.warn("notifications.shared_privacy_blocked", { violation: safe.violation });
      return null;
    }
  }

  return { body };
}

function parsePersonalTargetDestination(
  destination: string
):
  { kind: "rsvp"; rsvpId: string } | { kind: "organizer"; eventId: string; userId: string } | null {
  if (destination.startsWith("rsvp:")) {
    const rsvpId = destination.slice("rsvp:".length);
    return rsvpId ? { kind: "rsvp", rsvpId } : null;
  }
  if (destination.startsWith("organizer:")) {
    const rest = destination.slice("organizer:".length);
    const sep = rest.indexOf(":");
    if (sep <= 0) return null;
    const eventId = rest.slice(0, sep);
    const userId = rest.slice(sep + 1);
    return eventId && userId ? { kind: "organizer", eventId, userId } : null;
  }
  return null;
}

function aggregateOutcomes(outcomes: AttemptOutcome[]): AttemptOutcome {
  if (outcomes.some((o) => o.status === "accepted")) return { status: "accepted" };
  if (outcomes.some((o) => o.status === "uncertain"))
    return { status: "uncertain", reason: "unconfirmed" };
  if (outcomes.some((o) => o.status === "failed")) return { status: "failed", reason: "rejected" };
  return skipped;
}

async function deliverPersonalTarget(
  message: NotificationMessage,
  target: {
    destination: string;
    locale: Locale;
    authorize?: () => Promise<boolean>;
  },
  context: TransportContext
): Promise<AttemptOutcome> {
  const category = messageCategory(message);
  if (!category) return { status: "skipped", reason: "unsupported" };
  const parsed = parsePersonalTargetDestination(target.destination);
  if (!parsed) return { status: "skipped", reason: "invalid_destination" };
  if (parsed.kind === "organizer" && category !== "host_alerts") {
    return { status: "skipped", reason: "unsupported" };
  }
  if (parsed.kind === "rsvp" && category === "host_alerts") {
    return { status: "skipped", reason: "unsupported" };
  }

  const settingsId = target.destination;
  let userId: string | null = parsed.kind === "organizer" ? parsed.userId : null;
  if (parsed.kind === "rsvp") {
    const rsvp = await db.rSVP.findUnique({
      where: { id: parsed.rsvpId },
      select: { userId: true },
    });
    userId = rsvp?.userId ?? null;
  }
  if (!userId || userId === "system") return skipped;

  const rows = await db.notificationConnection.findMany({
    where: {
      ...active,
      userId,
      OR: [{ selected: true }, { bindings: { some: { revokedAt: null, settingsId } } }],
    },
    select: { id: true, generation: true, userId: true },
  });
  if (!rows.length) return skipped;

  const outcomes = await Promise.all(
    rows.map(async (endpoint) => {
      const finish = startDeliveryDiagnostic("apprise", "event", "apprise");
      const outcome = await context.run<AttemptOutcome>(async (signal) => {
        if (target.authorize && !(await target.authorize())) return skipped;
        const eventSelect = {
          id: true,
          title: true,
          slug: true,
          visibility: true,
          passwordHash: true,
          status: true,
          rsvpEnabled: true,
          startAt: true,
          hostAlertsEnabled: true,
        } as const;
        const [map, row, profileRow, scopeRow, liveEvent, liveRsvp] = await Promise.all([
          getFreshSystemConfigMap(),
          db.notificationConnection.findFirst({
            where: {
              id: endpoint.id,
              userId,
              generation: endpoint.generation,
              ...active,
              user: { deletedAt: null, deletionScheduledAt: null },
            },
            include: {
              user: {
                select: {
                  role: true,
                },
              },
              bindings: {
                where: {
                  settingsId,
                  revokedAt: null,
                  channel: "apprise",
                  connectionGeneration: endpoint.generation,
                },
              },
            },
          }),
          db.notificationSettings.findUnique({
            where: { id: profile(userId) },
            include: { categories: true },
          }),
          db.notificationSettings.findUnique({
            where: { id: settingsId },
            include: { categories: true },
          }),
          parsed.kind === "organizer"
            ? db.event.findFirst({
                where: {
                  id: parsed.eventId,
                  rsvpEnabled: true,
                  status: { notIn: ["CANCELLED", "DELETED"] },
                  OR: [{ hostId: userId }, { coHosts: { some: { userId } } }],
                },
                select: eventSelect,
              })
            : null,
          parsed.kind === "rsvp"
            ? db.rSVP.findFirst({
                where: {
                  id: parsed.rsvpId,
                  userId,
                  event: { rsvpEnabled: true, status: { notIn: ["CANCELLED", "DELETED"] } },
                },
                select: { id: true, event: { select: eventSelect } },
              })
            : null,
        ]);

        const resolvedEvent = parsed.kind === "organizer" ? liveEvent : (liveRsvp?.event ?? null);
        if (!row || !resolvedEvent) return skipped;
        if (parsed.kind === "organizer" && !resolvedEvent.hostAlertsEnabled) {
          return skipped;
        }
        if (!permits(map, row.user.role, row.providerKey, row.endpointKind)) return skipped;
        const api = await resolveAppriseConfig(map);
        if (api.status !== "configured") return skipped;
        const urls = decodeEndpoint(row, api.url);
        if (!urls) return skipped;

        const profileSettings = (profileRow as Settings | null) ?? defaultSettings();
        const policy = resolvePreference(category, profileSettings, scopeRow as Settings | null);
        if (!policy.channels.includes("apprise")) return skipped;

        if (scopeRow?.appriseSelectionMode === "CUSTOM" ? !row.bindings.length : !row.selected) {
          return skipped;
        }
        if (
          message.kind === "event_update" &&
          message.operation === "reminders" &&
          message.expectedStartAt != null &&
          (resolvedEvent.startAt.getTime() !== message.expectedStartAt ||
            resolvedEvent.startAt.getTime() <= Date.now())
        ) {
          return skipped;
        }

        const tier = getRecipientTier(row.providerKey);
        const rendered = await renderPersonalAppriseBody(
          message,
          target.locale,
          tier,
          resolvedEvent
        );
        if (!rendered || signal.aborted) return skipped;

        return sendAppriseNotificationWithSignal(
          api,
          { urls, body: rendered.body, format: "text" },
          signal
        );
      }, unconfirmed);
      finish([outcome]);
      return outcome;
    })
  );

  return aggregateOutcomes(outcomes);
}

export async function createPersonalAppriseAdapter(): Promise<NotificationAdapter> {
  const map = await getFreshSystemConfigMap();
  const api = await resolveAppriseConfig(map);
  const available = api.status === "configured" && allowedProviders(map, "ADMIN").length > 0;
  return {
    channel: "apprise",
    available,
    kinds: getChannelDescriptor("apprise").adapterKinds,
    async deliver(message, targets, context) {
      if (!available) {
        return targets.map(() => skipped);
      }
      if (message.kind === "connection_verification") {
        return targets.map(() => ({ status: "skipped" as const, reason: "unsupported" as const }));
      }
      return Promise.all(targets.map((t) => deliverPersonalTarget(message, t, context)));
    },
  };
}

export async function loginEndpoint(
  userId: string,
  id: string,
  generation: number,
  providerKey: string
) {
  const map = await getFreshSystemConfigMap();
  if (map.personal_login === "false" || getRecipientTier(providerKey) !== "private") return null;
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
