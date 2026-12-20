import "server-only";
import { trackHealth } from "./endpoint-health";
import type { AppriseDetail } from "@/lib/apprise/transport";
import { parseDestination } from "@/lib/apprise/paste-parse";
import { lockAccount } from "@/lib/login-methods";
import {
  getAppriseCapabilities,
  getAppriseCapabilitiesQuickly,
  providerAvailable,
  recheckCapabilities,
} from "@/lib/apprise/capabilities";
import {
  approvedOrigins,
  originAllowed,
  registry,
  recipientParts,
} from "@/lib/apprise/provider-registry.cjs";
import { createHmac, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Prisma } from "@/app/generated/prisma/client";
import { db } from "@/lib/db";
import { decryptConfigStrict, encryptConfig, getConfigEncryptionSecret } from "@/lib/crypto";
import { getFreshSystemConfigMap } from "@/lib/config";
import { getTranslator } from "@/i18n/server";
import { type Locale } from "@/i18n/config";
import { startDeliveryDiagnostic } from "@/lib/delivery-diagnostics";
import { getChannelDescriptor, getRecipientTier } from "./channels";
import { renderPersonalAppriseBody } from "./personal-apprise-body";
import { defaultSettings, resolvePreference, type Category, type Settings } from "./preferences";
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
async function lockPush(tx: Tx, userId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${profile(userId)},0))`;
}
export function permits(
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
function personalUrl(provider: ProviderKey, fields: Record<string, string>) {
  if (Object.keys(fields).some((k) => !providerFields[provider].some((field) => field === k)))
    throw invalid();
  if (isCustom(provider)) {
    const raw = fields.url;
    const m = registry[provider].patterns.url.exec(raw);
    if (!m || m[1] !== provider || !URL.canParse("https://" + m[3])) throw invalid();
    return provider + "://" + (m[2] ?? "") + m[3] + "/" + m[4];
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
  const [rows, settings, capabilities] = await Promise.all([
    db.notificationConnection.findMany({
      where: {
        channel: "apprise",
        userId,
        OR: [{ status: "ACTIVE" }, { status: "PENDING", expiresAt: { gt: new Date() } }],
      },
      select: {
        id: true,
        lastSuccessAt: true,
        lastFailureAt: true,
        consecutiveFailures: true,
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
    getAppriseCapabilitiesQuickly(api),
  ]);
  if (!rows.length && (!allowed.length || api.status !== "configured")) return null;
  const isEventScope = scope.kind !== "profile";
  return {
    ...(approvedOrigins(map.apprise_trusted_origins)?.length
      ? { origins: approvedOrigins(map.apprise_trusted_origins)! }
      : {}),
    allowed:
      api.status === "configured" ? allowed.filter((k) => providerAvailable(capabilities, k)) : [],
    revision: settings?.revision ?? 0,
    mode: settings?.appriseSelectionMode ?? "INHERIT",
    endpoints: rows
      .filter(
        (row) =>
          !isEventScope || (row.status === "ACTIVE" && allowed.some((p) => p === row.providerKey))
      )
      .map((row) => {
        const pauseReason = !permits(map, user.role, row.providerKey, row.endpointKind)
          ? ("disabled" as const)
          : api.status !== "configured" || !decodeEndpoint(row, api.url)
            ? ("server" as const)
            : !originAllowed(map, user.role, row.providerKey, decodeEndpoint(row, api.url))
              ? ("origin" as const)
              : !providerAvailable(capabilities, row.providerKey as ProviderKey)
                ? ("unavailable" as const)
                : null;
        return {
          id: row.id,
          ...(row.lastSuccessAt || row.lastFailureAt
            ? {
                health: {
                  lastSuccessAt: row.lastSuccessAt?.getTime(),
                  lastFailureAt: row.lastFailureAt?.getTime(),
                  consecutiveFailures: row.consecutiveFailures,
                },
              }
            : {}),
          label: row.label,
          provider: row.providerKey as ProviderKey,
          tier: getRecipientTier(row.providerKey),
          pending: row.status === "PENDING",
          ...(!isEventScope && row.loginIdentities?.length ? { signIn: true } : {}),
          paused: !!pauseReason,
          ...(pauseReason ? { pauseReason } : {}),
          selected:
            isEventScope && settings?.appriseSelectionMode === "CUSTOM"
              ? row.bindings.length > 0
              : row.selected,
        };
      }),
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
  z.strictObject({ action: z.literal("test"), id: z.string().min(1).max(128) }),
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
function deriveTargetKey(recipient: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(recipient, salt, 32, (error, key) => (error ? reject(error) : resolve(key)));
  });
}
async function limitPush(
  userId: string,
  input: { provider: ProviderKey; fields: Record<string, string> }
) {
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
}

async function testEndpoint(userId: string, id: string, locale: Locale) {
  const initial = await db.notificationConnection.findFirst({ where: { id, userId, ...active } });
  const api = await resolveAppriseConfig(await getFreshSystemConfigMap());
  if (!initial || api.status !== "configured" || !providers.some((k) => k === initial.providerKey))
    throw reject();
  const provider = initial.providerKey as ProviderKey;
  const urls = decodeEndpoint(initial, api.url);
  const fields = urls && parseDestination(provider, urls);
  if (!urls || !fields || personalUrl(provider, fields) !== urls) throw invalid();
  await limitPush(userId, { provider, fields });
  const t = await getTranslator(locale);
  let detail: AppriseDetail | undefined;
  const finish = startDeliveryDiagnostic("apprise", "endpoint_test", "apprise");
  const result = await createTransportContext().run<AttemptOutcome>(async (signal) => {
    const [map, row] = await Promise.all([
      getFreshSystemConfigMap(),
      db.notificationConnection.findFirst({
        where: {
          ...active,
          id,
          userId,
          generation: initial.generation,
          providerKey: provider,
          user: { deletedAt: null, deletionScheduledAt: null },
        },
        include: { user: { select: { role: true } } },
      }),
    ]);
    const current = await resolveAppriseConfig(map);
    if (
      !row ||
      current.status !== "configured" ||
      !permits(map, row.user.role, provider, row.endpointKind) ||
      !originAllowed(map, row.user.role, provider, urls) ||
      decodeEndpoint(row, current.url) !== urls ||
      signal.aborted
    )
      return skipped;
    return sendAppriseNotificationWithSignal(
      current,
      {
        urls,
        title: t("Notifications.titleTest"),
        type: "info",
        body: t("Ui.Notifications.testNotice"),
        format: "text",
      },
      signal,
      (value) => {
        detail = value;
      }
    );
  }, unconfirmed);
  finish([result], detail);
  trackHealth(initial, result, detail);
  if (result.status !== "accepted") throw new Error("testUnconfirmed");
}

async function begin(userId: string, input: Extract<Input, { action: "begin" }>, locale: Locale) {
  const urls = personalUrl(input.provider, input.fields);
  const kind = isCustom(input.provider) ? "admin_custom" : "reviewed_provider";
  await limitPush(userId, input);
  const checkedApi = await resolveAppriseConfig(await getFreshSystemConfigMap());
  const capabilities = await getAppriseCapabilities(checkedApi);
  if (!providerAvailable(capabilities, input.provider)) throw new Error("providerUnavailable");
  const code = randomInt(10000000, 100000000).toString();
  const id = await db.$transaction(async (tx) => {
    await lockAccount(tx, userId);
    const user = await account(tx, userId);
    const map = await currentMap(tx);
    const api = await resolveAppriseConfig(map);
    recheckCapabilities(checkedApi, api);
    if (api.status !== "configured" || !permits(map, user.role, input.provider, kind))
      throw reject();
    if (!originAllowed(map, user.role, input.provider, urls)) throw invalid();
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
  const outcome = await submitPush({ userId, id, generation: 1 }, createTransportContext(), {
    title: t("Notifications.titleVerification"),
    body: t("Notifications.verificationBody", { code }),
    provider: input.provider,
    fields: input.fields,
  });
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
  if (input.action === "test") return testEndpoint(userId, input.id, locale);
  if (input.action === "begin") return begin(userId, input, locale);
  const checkedApi =
    input.action === "select" && input.ids.length > 0
      ? await resolveAppriseConfig(await getFreshSystemConfigMap())
      : null;
  const capabilities = checkedApi ? await getAppriseCapabilitiesQuickly(checkedApi) : null;
  const ok = await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended('telegram:bot-config',0))`;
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
    if (input.action === "verify") {
      const map = await currentMap(tx);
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
      if (api.status !== "configured" || !decodeEndpoint(row, api.url, map, user.role))
        return false;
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
    const isEventScope = scope.kind !== "profile";
    if (isEventScope && input.mode === "INHERIT" && input.ids.length > 0) throw reject();
    const settingsId = scopeSettingsId(scope, userId);
    if (isEventScope)
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${settingsId},0))`;
    const map = await currentMap(tx);
    const existing = await tx.notificationSettings.findUnique({ where: { id: settingsId } });
    if ((existing?.revision ?? 0) !== input.revision) throw new Error("settingsChanged");
    const rows = await tx.notificationConnection.findMany({
      where: { userId, ...active, id: { in: input.ids } },
      include: {
        bindings: {
          where: { settingsId, revokedAt: null },
          select: { id: true, connectionGeneration: true },
        },
      },
    });
    const api = await resolveAppriseConfig(map);
    const usable = (r: (typeof rows)[number]) =>
      permits(map, user.role, r.providerKey, r.endpointKind) &&
      api.status === "configured" &&
      !!decodeEndpoint(r, api.url, map, user.role);
    const retainedInScope = (r: (typeof rows)[number]) =>
      isEventScope
        ? existing?.appriseSelectionMode === "CUSTOM" &&
          r.bindings.some((b) => b.connectionGeneration === r.generation)
        : r.selected;
    const newlySelected = rows.filter((r) => !retainedInScope(r));
    // A paused destination can stay selected in the same scope so it resumes when the pause ends,
    // but it can't be newly selected or copied across scopes.
    if (rows.length !== input.ids.length || newlySelected.some((r) => !usable(r))) throw reject();
    if (newlySelected.length > 0 && checkedApi) {
      recheckCapabilities(checkedApi, api);
    }
    if (
      capabilities &&
      newlySelected.some((r) => !providerAvailable(capabilities, r.providerKey as ProviderKey))
    )
      throw new Error("providerUnavailable");
    const event =
      scope.kind === "organizer"
        ? await tx.event.findUniqueOrThrow({ where: { id: scope.eventId } })
        : null;
    const mode = isEventScope ? input.mode : "INHERIT";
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
    // Destinations of a disabled provider aren't offered for selection, so leave them as they are.
    const offered = { providerKey: { in: allowedProviders(map, user.role) } };
    if (scope.kind === "profile") {
      await tx.notificationConnection.updateMany({
        where: { userId, ...active },
        data: { selected: false },
      });
      await tx.notificationConnection.updateMany({
        where: { userId, ...active, id: { in: input.ids } },
        data: { selected: true },
      });
    } else {
      await tx.notificationBinding.deleteMany({
        where: {
          settingsId,
          channel: "apprise",
          ...(mode === "CUSTOM"
            ? { OR: [{ connectionId: { in: input.ids } }, { connection: offered }] }
            : {}),
        },
      });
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
export function decodeEndpoint(
  row: { destination: string; userId: string; providerKey: string | null },
  server: string,
  map?: Record<string, string>,
  role = ""
) {
  try {
    const secret = JSON.parse(decryptConfigStrict(row.destination));
    if (
      secret.userId === row.userId &&
      secret.provider === row.providerKey &&
      secret.server === server &&
      typeof secret.urls === "string" &&
      (!map || originAllowed(map, role, row.providerKey, secret.urls))
    )
      return secret.urls as string;
  } catch {}
  return null;
}
type Target = {
  userId: string;
  id: string;
  generation: number;
};
async function submitPush(
  target: Target,
  context: TransportContext,
  verify: { title: string; provider: ProviderKey; body: string; fields: Record<string, string> }
) {
  const { userId, id, generation } = target;
  let detail: AppriseDetail | undefined;
  const finish = startDeliveryDiagnostic("apprise", "verification", "apprise");
  const result = await context.run<AttemptOutcome>(async (signal) => {
    // Recheck after provider validation as well as on admission to the queue.
    const validate = registry[verify.provider].preflight;
    for (let pass = 0; ; pass++) {
      const [map, row] = await Promise.all([
        getFreshSystemConfigMap(),
        db.notificationConnection.findFirst({
          where: {
            id,
            userId,
            generation,
            channel: "apprise",
            revokedAt: null,
            user: { deletedAt: null, deletionScheduledAt: null },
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
          },
          include: {
            user: { select: { role: true } },
          },
        }),
      ]);
      if (!row || !permits(map, row.user.role, row.providerKey, row.endpointKind)) return skipped;
      const api = await resolveAppriseConfig(map);
      if (api.status !== "configured") return skipped;
      const urls = decodeEndpoint(row, api.url, map, row.user.role);
      if (!urls) return skipped;
      if (validate && pass === 0) {
        if (signal.aborted) return skipped;
        if (validate === "pushover_validate") {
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
          verify.fields.botToken &&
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
      if (!verify.body || signal.aborted) return skipped;
      return sendAppriseNotificationWithSignal(
        api,
        { urls, title: verify.title, type: "info", body: verify.body, format: "text" },
        signal,
        (value) => {
          detail = value;
        }
      );
    }
  }, unconfirmed);
  finish([result], detail);
  return result;
}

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
      let detail: AppriseDetail | undefined;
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
        const urls = decodeEndpoint(row, api.url, map, row.user.role);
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
          resolvedEvent,
          row.providerKey
        );
        if (!rendered || signal.aborted) return skipped;

        return sendAppriseNotificationWithSignal(
          api,
          { urls, ...rendered, format: "text" },
          signal,
          (value) => {
            detail = value;
          }
        );
      }, unconfirmed);
      finish([outcome], detail);
      trackHealth(endpoint, outcome, detail);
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
  if (
    !row ||
    !permits(map, row.user.role, providerKey, row.endpointKind) ||
    !registry[providerKey as ProviderKey]?.loginService ||
    (providerKey === "barks" && row.user.role !== "ADMIN")
  )
    return null;
  const api = await resolveAppriseConfig(map);
  if (api.status !== "configured") return null;
  const urls = decodeEndpoint(row, api.url, map, row.user.role);
  return urls ? { api, urls } : null;
}
