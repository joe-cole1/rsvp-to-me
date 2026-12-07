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

export const REVIEWED_PERSONAL_PROVIDERS = [
  "discord",
  "pushover",
  "ntfy",
  "slack",
  "pushbullet",
  "telegram",
] as const;

export type ReviewedPersonalProvider = (typeof REVIEWED_PERSONAL_PROVIDERS)[number];

export const TELEGRAM_BOT_TOKEN_PATTERN = /^\d{5,16}:[A-Za-z0-9_-]{20,128}$/;
export const TELEGRAM_PRIVATE_CHAT_ID_PATTERN = /^[1-9]\d{4,19}$/;

const DISCORD_WEBHOOK_ID_PATTERN = /^\d{15,25}$/;
const DISCORD_WEBHOOK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{30,128}$/;
const PUSHOVER_KEY_PATTERN = /^[A-Za-z0-9]{20,64}$/;
const PUSHOVER_DEVICE_PATTERN = /^[A-Za-z0-9_-]{1,25}$/;
const NTFY_TOPIC_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const NTFY_TOKEN_PATTERN = /^[A-Za-z0-9_-]{10,128}$/;
const SLACK_SEGMENT_PATTERN = /^[A-Za-z0-9]{6,32}$/;
const SLACK_FINAL_SEGMENT_PATTERN = /^[A-Za-z0-9]{16,64}$/;
const PUSHBULLET_TOKEN_PATTERN = /^[A-Za-z0-9._-]{16,128}$/;
const PUSHBULLET_DEVICE_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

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

function appendValidatedQuery(baseUrl: string, query?: URLSearchParams): string {
  if (!query) return assertSingleAppriseUrl(baseUrl);
  assertSafeAppriseQueryParams(query);
  const serialized = query.toString();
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
    DISCORD_WEBHOOK_ID_PATTERN,
    "Discord webhook ID"
  );
  const webhookToken = requireMatchingField(
    input.webhookToken,
    DISCORD_WEBHOOK_TOKEN_PATTERN,
    "Discord webhook token"
  );
  return assertSingleAppriseUrl(`discord://${webhookId}/${webhookToken}`);
}

export function buildPushoverPersonalUrl(input: {
  userKey: string;
  apiToken: string;
  device?: string;
}): string {
  const userKey = requireMatchingField(input.userKey, PUSHOVER_KEY_PATTERN, "Pushover user key");
  const apiToken = requireMatchingField(input.apiToken, PUSHOVER_KEY_PATTERN, "Pushover API token");
  if (input.device !== undefined && input.device !== "") {
    const device = requireMatchingField(
      input.device,
      PUSHOVER_DEVICE_PATTERN,
      "Pushover device name"
    );
    return assertSingleAppriseUrl(`pover://${userKey}@${apiToken}/${device}`);
  }
  return assertSingleAppriseUrl(`pover://${userKey}@${apiToken}`);
}

/**
 * Build a fixed-origin `ntfys://ntfy.sh/{topic}` URL (never cleartext `ntfy://`).
 */
export function buildNtfyPersonalUrl(input: { topic: string; token?: string }): string {
  const topic = requireMatchingField(input.topic, NTFY_TOPIC_PATTERN, "ntfy topic");
  const hasToken = input.token !== undefined && input.token !== "";
  const token = hasToken
    ? requireMatchingField(input.token!, NTFY_TOKEN_PATTERN, "ntfy access token")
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
  const tokenA = requireMatchingField(input.tokenA, SLACK_SEGMENT_PATTERN, "Slack token A");
  const tokenB = requireMatchingField(input.tokenB, SLACK_SEGMENT_PATTERN, "Slack token B");
  const tokenC = requireMatchingField(input.tokenC, SLACK_FINAL_SEGMENT_PATTERN, "Slack token C");
  return assertSingleAppriseUrl(`slack://${tokenA}/${tokenB}/${tokenC}`);
}

export function buildPushbulletPersonalUrl(input: {
  accessToken: string;
  deviceId?: string;
}): string {
  const accessToken = requireMatchingField(
    input.accessToken,
    PUSHBULLET_TOKEN_PATTERN,
    "Pushbullet access token"
  );
  if (input.deviceId !== undefined && input.deviceId !== "") {
    const deviceId = requireMatchingField(
      input.deviceId,
      PUSHBULLET_DEVICE_PATTERN,
      "Pushbullet device ID"
    );
    return assertSingleAppriseUrl(`pbul://${accessToken}/${deviceId}`);
  }
  return assertSingleAppriseUrl(`pbul://${accessToken}`);
}

export function buildTelegramPersonalUrl(input: { botToken: string; chatId: string }): string {
  return buildTelegramGatewayUrl(input);
}

export type ReviewedProviderInput =
  | { provider: "discord"; webhookId: string; webhookToken: string }
  | { provider: "pushover"; userKey: string; apiToken: string; device?: string }
  | { provider: "ntfy"; topic: string; token?: string }
  | { provider: "slack"; tokenA: string; tokenB: string; tokenC: string }
  | { provider: "pushbullet"; accessToken: string; deviceId?: string }
  | { provider: "telegram"; botToken: string; chatId: string };

/**
 * Construct a single-recipient Apprise URL for one of the 6 reviewed fixed-origin providers.
 */
export function buildReviewedProviderUrl(input: ReviewedProviderInput): string {
  switch (input.provider) {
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
      throw new AppriseBuilderError("Unsupported personal notification provider.");
  }
}
