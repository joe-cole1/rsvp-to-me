import {
  TELEGRAM_BOT_TOKEN_PATTERN,
  TELEGRAM_PRIVATE_CHAT_ID_PATTERN,
} from "@/lib/gateway-policy.cjs";
import { registry, providers, isCustom } from "./provider-registry.cjs";

export class AppriseBuilderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AppriseBuilderError";
  }
}

export const FORBIDDEN_APPRISE_QUERY_PARAMS = new Set([
  "cc",
  "bcc",
  "to",
  "redirect",
  "verify",
  "retry",
  "retries",
  "max_retries",
  "rto",
  "cto",
]);

export const REVIEWED_PERSONAL_PROVIDERS = providers.filter((k) => !isCustom(k));
export { TELEGRAM_BOT_TOKEN_PATTERN, TELEGRAM_PRIVATE_CHAT_ID_PATTERN };

/**
 * Reject forbidden recipient-expansion, redirect, TLS-verify, or retry query overrides.
 */
export function assertSafeAppriseQueryParams(params: URLSearchParams): void {
  for (const [key, value] of params.entries()) {
    if (!key || /[\s\r\n\0]/.test(key)) {
      throw new AppriseBuilderError("Invalid Apprise query parameter name.");
    }
    if (FORBIDDEN_APPRISE_QUERY_PARAMS.has(key.toLowerCase())) {
      throw new AppriseBuilderError(`Forbidden Apprise query parameter: ${key.toLowerCase()}.`);
    }
    if (/[\r\n\0]/.test(value)) {
      throw new AppriseBuilderError("Invalid Apprise query parameter value.");
    }
  }
}

function assertSingleAppriseUrl(url: string): string {
  if (!url || /[\s\r\n\0,]/.test(url)) {
    throw new AppriseBuilderError("Apprise URL must be a single URL without whitespace or commas.");
  }
  return url;
}

function requireMatchingField(value: string, pattern: RegExp, label: string): string {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new AppriseBuilderError(`Invalid ${label}.`);
  }
  return value;
}

function requireSpecificDevice(value: string, pattern: RegExp, label: string): string {
  const checked = requireMatchingField(value, pattern, label);
  if (/^all_devices$/i.test(checked)) {
    throw new AppriseBuilderError(`Invalid ${label}.`);
  }
  return checked;
}

function appendValidatedQuery(baseUrl: string, query?: URLSearchParams): string {
  if (!query) return assertSingleAppriseUrl(baseUrl);
  assertSafeAppriseQueryParams(query);
  const serialized = Array.from(query.entries())
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
  return assertSingleAppriseUrl(serialized ? `${baseUrl}?${serialized}` : baseUrl);
}

/**
 * Build a single-recipient Telegram Bot API URL (`tgram://`) for private chats only.
 */
export function buildTelegramGatewayUrl(input: { botToken: string; chatId: string }): string {
  const botToken = requireMatchingField(
    input.botToken,
    TELEGRAM_BOT_TOKEN_PATTERN,
    "Telegram bot token"
  );
  const chatId = requireMatchingField(
    input.chatId,
    TELEGRAM_PRIVATE_CHAT_ID_PATTERN,
    "Telegram private chat ID"
  );
  return assertSingleAppriseUrl(`tgram://${botToken}/${chatId}`);
}

export function buildDiscordPersonalUrl(input: {
  webhookId: string;
  webhookToken: string;
}): string {
  const webhookId = requireMatchingField(
    input.webhookId,
    registry.discord.patterns.webhookId,
    "Discord webhook ID"
  );
  const webhookToken = requireMatchingField(
    input.webhookToken,
    registry.discord.patterns.webhookToken,
    "Discord webhook token"
  );
  return assertSingleAppriseUrl(`discord://${webhookId}/${webhookToken}`);
}

export function buildPushoverPersonalUrl(input: {
  userKey: string;
  apiToken: string;
  device: string;
}): string {
  const userKey = requireMatchingField(
    input.userKey,
    registry.pushover.patterns.userKey,
    "Pushover user key"
  );
  const apiToken = requireMatchingField(
    input.apiToken,
    registry.pushover.patterns.apiToken,
    "Pushover API token"
  );
  const device = requireSpecificDevice(
    input.device,
    registry.pushover.patterns.device,
    "Pushover device name"
  );
  return assertSingleAppriseUrl(`pover://${userKey}@${apiToken}/${device}`);
}

/**
 * Build a fixed-origin `ntfys://ntfy.sh/{topic}` URL (never cleartext `ntfy://`).
 */
export function buildNtfyPersonalUrl(input: { topic: string; token?: string }): string {
  const topic = requireMatchingField(input.topic, registry.ntfy.patterns.topic, "ntfy topic");
  const hasToken = input.token !== undefined && input.token !== "";
  const token = hasToken
    ? requireMatchingField(input.token!, registry.ntfy.patterns.token, "ntfy access token")
    : undefined;

  const probe = new URL(token ? `https://${token}@ntfy.sh/${topic}` : `https://ntfy.sh/${topic}`);
  if (
    probe.protocol !== "https:" ||
    probe.hostname !== "ntfy.sh" ||
    probe.port !== "" ||
    probe.pathname !== `/${topic}` ||
    probe.search !== "" ||
    probe.hash !== ""
  ) {
    throw new AppriseBuilderError("Invalid ntfy destination.");
  }

  return appendValidatedQuery(
    token ? `ntfys://${token}@ntfy.sh/${topic}` : `ntfys://ntfy.sh/${topic}`
  );
}

export function buildSlackPersonalUrl(input: {
  tokenA: string;
  tokenB: string;
  tokenC: string;
}): string {
  const tokenA = requireMatchingField(
    input.tokenA,
    registry.slack.patterns.tokenA,
    "Slack token A"
  );
  const tokenB = requireMatchingField(
    input.tokenB,
    registry.slack.patterns.tokenB,
    "Slack token B"
  );
  const tokenC = requireMatchingField(
    input.tokenC,
    registry.slack.patterns.tokenC,
    "Slack token C"
  );
  return assertSingleAppriseUrl(`slack://${tokenA}/${tokenB}/${tokenC}`);
}

export function buildPushbulletPersonalUrl(input: {
  accessToken: string;
  deviceId: string;
}): string {
  const accessToken = requireMatchingField(
    input.accessToken,
    registry.pushbullet.patterns.accessToken,
    "Pushbullet access token"
  );
  const deviceId = requireSpecificDevice(
    input.deviceId,
    registry.pushbullet.patterns.deviceId,
    "Pushbullet device ID"
  );
  return assertSingleAppriseUrl(`pbul://${accessToken}/${deviceId}`);
}

export function buildTelegramPersonalUrl(input: { botToken: string; chatId: string }): string {
  return buildTelegramGatewayUrl(input);
}

export type ReviewedProviderInput =
  | { provider: "gchat"; space: string; chatKey: string; chatToken: string }
  | { provider: "prowl"; prowlKey: string }
  | { provider: "discord"; webhookId: string; webhookToken: string }
  | { provider: "pushover"; userKey: string; apiToken: string; device: string }
  | { provider: "ntfy"; topic: string; token?: string }
  | { provider: "slack"; tokenA: string; tokenB: string; tokenC: string }
  | { provider: "pushbullet"; accessToken: string; deviceId: string }
  | { provider: "telegram"; botToken: string; chatId: string };

/**
 * Construct a single-recipient Apprise URL for one of the reviewed fixed-origin providers.
 */
export function buildReviewedProviderUrl(input: ReviewedProviderInput): string {
  switch (input.provider) {
    case "gchat": {
      const { space, chatKey, chatToken } = registry.gchat.patterns;
      // Google pads some tokens with "=", which its webhook URL shows as "%3D".
      const token = requireMatchingField(
        String(input.chatToken).replace(/%3D/gi, "="),
        chatToken,
        "chatToken"
      );
      return assertSingleAppriseUrl(
        "gchat://" +
          [
            requireMatchingField(input.space, space, "space"),
            requireMatchingField(input.chatKey, chatKey, "chatKey"),
            encodeURIComponent(token),
          ].join("/")
      );
    }
    case "prowl": {
      const d = registry[input.provider];
      const fields: Record<string, string> = input;
      return assertSingleAppriseUrl(
        d.schemas[0] +
          "://" +
          d.fields.map((k) => requireSpecificDevice(fields[k], d.patterns[k], k)).join("/")
      );
    }
    case "discord":
      return buildDiscordPersonalUrl(input);
    case "pushover":
      return buildPushoverPersonalUrl(input);
    case "ntfy":
      return buildNtfyPersonalUrl(input);
    case "slack":
      return buildSlackPersonalUrl(input);
    case "pushbullet":
      return buildPushbulletPersonalUrl(input);
    case "telegram":
      return buildTelegramPersonalUrl(input);
    default:
      input satisfies never;
      throw new AppriseBuilderError("Unsupported personal notification provider.");
  }
}
