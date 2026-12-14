import { configDigest } from "./crypto";
import {
  detectLegacyTransportStatus,
  LEGACY_EMAIL_DB_KEYS,
  LEGACY_SMS_DB_KEYS,
  resolveEffectiveDeliveryDetails,
  type LegacyChannelStatus,
  type LegacyRemediationState,
} from "./delivery-policy.cjs";

export const LEGACY_CLEANUP_TTL_MS = 15 * 60 * 1000;
export const LEGACY_CLEANUP_PURPOSE_PREFIX = "legacy_cleanup:";

export type LegacyChannel = "email" | "sms";

export type LegacyUnlockSummary = {
  confirmationToken: string;
  testedProvider: string;
  expiresAt: string;
  keysToRemove: string[];
};

export type SafeLegacyChannelStatus = LegacyChannelStatus & {
  uiState: LegacyRemediationState | "tested_ready";
  keysToRemove: string[];
  survivingSummary: string[];
  unlock: LegacyUnlockSummary | null;
};

export type SafeLegacyNotificationStatus = {
  email: SafeLegacyChannelStatus;
  sms: SafeLegacyChannelStatus;
  hasAnyLegacyDb: boolean;
  hasAnyLegacyEnv: boolean;
  hasAnyNotice: boolean;
};

export function legacyChannelRemovals(
  channel: LegacyChannel,
  map: Record<string, string>
): string[] {
  const keys: string[] = [];
  if (channel === "email") {
    if (map.email_provider?.trim() === "cloudflare") keys.push("email_provider");
    for (const key of LEGACY_EMAIL_DB_KEYS) {
      if (Object.hasOwn(map, key) && map[key] !== "") {
        keys.push(key);
      } else if (Object.hasOwn(map, key)) {
        keys.push(key);
      }
    }
    return keys;
  }

  if (map.sms_provider?.trim() === "twilio") keys.push("sms_provider");
  for (const key of LEGACY_SMS_DB_KEYS) {
    if (Object.hasOwn(map, key)) {
      keys.push(key);
    }
  }
  return keys;
}

export function effectiveConfigRevision(
  channel: LegacyChannel,
  map: Record<string, string>,
  env: Record<string, string | undefined> = process.env
): string {
  const details = resolveEffectiveDeliveryDetails(map, env, { allowConsole: false });
  if (channel === "email") {
    const provider = details.emailSelection.provider;
    let activeConfig: unknown = null;
    if (provider === "smtp") activeConfig = details.smtpConfig;
    else if (provider === "cloudflare_api") activeConfig = details.cloudflareApiConfig;
    else if (provider === "apprise") activeConfig = details.appriseEmailGateway;
    return configDigest(
      "legacy-cleanup-rev:v1",
      "email",
      provider,
      details.emailSelection.source,
      details.from,
      details.emailOperational,
      activeConfig
    );
  }
  return configDigest(
    "legacy-cleanup-rev:v1",
    "sms",
    details.smsSelection.provider,
    details.smsSelection.source,
    details.appriseSmsGateway,
    details.smsOperational
  );
}

export function legacyKeyStateDigest(channel: LegacyChannel, map: Record<string, string>): string {
  const removals = legacyChannelRemovals(channel, map).sort();
  return configDigest(
    "legacy-cleanup-keys:v1",
    channel,
    removals.map((key) => [key, map[key] ?? ""])
  );
}

export function legacyCleanupBindingDigest(input: {
  userId: string;
  sessionId: string;
  channel: LegacyChannel;
  provider: string;
  revision: string;
  keyState: string;
}): string {
  return configDigest(
    "legacy-cleanup-bind:v1",
    input.userId,
    input.sessionId,
    input.channel,
    input.provider,
    input.revision,
    input.keyState
  );
}

function buildSurvivingSummary(
  channel: LegacyChannel,
  status: LegacyChannelStatus,
  map: Record<string, string>,
  env: Record<string, string | undefined>
): string[] {
  const retained: string[] = [];
  if (channel === "email") {
    if (
      status.effectiveProvider === "smtp" ||
      status.effectiveProvider === "cloudflare_api" ||
      status.effectiveProvider === "apprise"
    ) {
      retained.push(`provider:${status.effectiveProvider}:${status.providerSource}`);
    }
    if (map.email_from || env.EMAIL_FROM) retained.push("email_from");
    if (map.smtp_host || env.SMTP_HOST) retained.push("smtp");
    if (map.cloudflare_account_id || env.CLOUDFLARE_ACCOUNT_ID) retained.push("cloudflare_api");
    if (map.apprise_email_url || env.APPRISE_EMAIL_URL) retained.push("apprise_email");
  } else {
    if (status.effectiveProvider === "apprise") {
      retained.push(`provider:${status.effectiveProvider}:${status.providerSource}`);
    }
    if (map.apprise_sms_url || env.APPRISE_SMS_URL) retained.push("apprise_sms");
    if (map.apprise_api_url || env.APPRISE_API_URL) retained.push("apprise_api");
  }
  if (status.hasLegacyEnv) {
    retained.push("legacy_env");
  }
  return retained;
}

export function getLegacyNotificationStatus(
  map: Record<string, string>,
  env: Record<string, string | undefined> = process.env,
  unlocks: Partial<Record<LegacyChannel, LegacyUnlockSummary>> = {}
): SafeLegacyNotificationStatus {
  const detected = detectLegacyTransportStatus(map, env, { allowConsole: false });

  const decorate = (channel: LegacyChannel, base: LegacyChannelStatus): SafeLegacyChannelStatus => {
    const keysToRemove = legacyChannelRemovals(channel, map);
    const activeUnlock =
      base.hasLegacyDb && base.replacementReady && unlocks[channel] ? unlocks[channel]! : null;
    const uiState = activeUnlock ? "tested_ready" : base.state;
    return {
      ...base,
      uiState,
      keysToRemove,
      survivingSummary: buildSurvivingSummary(channel, base, map, env),
      unlock: activeUnlock,
    };
  };

  const email = decorate("email", detected.email);
  const sms = decorate("sms", detected.sms);

  return {
    email,
    sms,
    hasAnyLegacyDb: email.hasLegacyDb || sms.hasLegacyDb,
    hasAnyLegacyEnv: email.hasLegacyEnv || sms.hasLegacyEnv,
    hasAnyNotice: email.state !== "clean" || sms.state !== "clean",
  };
}
