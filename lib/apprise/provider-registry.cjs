// Shared by browser forms, server delivery, and standalone upgrade checks.
// Keep this module free of Node APIs and validation libraries.
const DISCORD_WEBHOOK_ID_PATTERN = /^\d{15,25}$/;
const DISCORD_WEBHOOK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{30,128}$/;
const PUSHOVER_KEY_PATTERN = /^[A-Za-z0-9]{20,64}$/;
const PUSHOVER_DEVICE_PATTERN = /^[A-Za-z0-9_-]{1,25}$/;
const NTFY_TOPIC_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const NTFY_TOKEN_PATTERN = /^tk_[A-Za-z0-9_-]{7,125}$/;
const SLACK_SEGMENT_PATTERN = /^[A-Za-z0-9]{6,32}$/;
const SLACK_FINAL_SEGMENT_PATTERN = /^[A-Za-z0-9]{16,64}$/;
const PUSHBULLET_TOKEN_PATTERN = /^[A-Za-z0-9._-]{16,128}$/;
const PUSHBULLET_DEVICE_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const TELEGRAM_BOT_TOKEN_PATTERN = /^\d{5,16}:[A-Za-z0-9_-]{20,128}$/;
const TELEGRAM_PRIVATE_CHAT_ID_PATTERN = /^[1-9]\d{4,19}$/;

const customUrl =
  /^(barks|ntfys):\/\/(tk_[a-zA-Z0-9_-]{7,125}@)?([a-zA-Z0-9.-]+(?::\d{1,5})?)\/([a-zA-Z0-9_-]{1,128})$/;
function descriptor(
  displayName,
  scheme,
  patterns,
  recipientFields,
  loginService = null,
  preflight = null
) {
  const custom = Object.hasOwn(patterns, "url");
  return {
    displayName,
    schemas: [scheme],
    patterns,
    fields: Object.keys(patterns),
    recipientFields,
    loginService,
    preflight,
    tier: loginService ? "private" : "shared",
    endpointKind: custom ? "admin_custom" : "reviewed_provider",
    roles: custom ? ["ADMIN"] : ["ADMIN", "HOST", "GUEST"],
    hintKey: "pushHelp",
  };
}
const registry = {
  discord: descriptor(
    "Discord",
    "discord",
    { webhookId: DISCORD_WEBHOOK_ID_PATTERN, webhookToken: DISCORD_WEBHOOK_TOKEN_PATTERN },
    ["webhookId"]
  ),
  pushover: descriptor(
    "Pushover",
    "pover",
    {
      userKey: PUSHOVER_KEY_PATTERN,
      apiToken: PUSHOVER_KEY_PATTERN,
      device: PUSHOVER_DEVICE_PATTERN,
    },
    ["userKey", "device"],
    "pushover",
    "pushover_validate"
  ),
  ntfy: descriptor("ntfy.sh", "ntfys", { topic: NTFY_TOPIC_PATTERN, token: NTFY_TOKEN_PATTERN }, [
    "topic",
  ]),
  slack: descriptor(
    "Slack",
    "slack",
    {
      tokenA: SLACK_SEGMENT_PATTERN,
      tokenB: SLACK_SEGMENT_PATTERN,
      tokenC: SLACK_FINAL_SEGMENT_PATTERN,
    },
    ["tokenA", "tokenB"]
  ),
  pushbullet: descriptor(
    "Pushbullet",
    "pbul",
    { accessToken: PUSHBULLET_TOKEN_PATTERN, deviceId: PUSHBULLET_DEVICE_PATTERN },
    ["deviceId"],
    "pushbullet"
  ),
  telegram: descriptor(
    "Telegram Bot",
    "tgram",
    { botToken: TELEGRAM_BOT_TOKEN_PATTERN, chatId: TELEGRAM_PRIVATE_CHAT_ID_PATTERN },
    ["chatId"],
    "personal_telegram",
    "telegram_private_chat"
  ),
  barks: descriptor("Bark (HTTPS)", "barks", { url: customUrl }, ["url"], "barks"),
  ntfys: descriptor("ntfy (HTTPS)", "ntfys", { url: customUrl }, ["url"]),
};
const setupLinks = {
  discord: "https://support.discord.com/hc/en-us/articles/228383668-Intro-to-Webhooks",
  slack: "https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/",
  ntfy: "https://ntfy.sh/docs/subscribe/phone/",
  pushover: "https://pushover.net/api",
  pushbullet: "https://docs.pushbullet.com/",
  telegram: "https://core.telegram.org/bots/tutorial",
  barks: "https://github.com/Finb/Bark",
  ntfys: "https://ntfy.sh/docs/subscribe/phone/",
};
const providers = Object.keys(registry);
for (const key of providers) {
  registry[key].helpUrl = setupLinks[key];
  registry[key].hintKey = "setup_" + key;
}
const isCustom = (key) =>
  Object.hasOwn(registry, key) && registry[key].endpointKind === "admin_custom";
const project = (field) => Object.fromEntries(providers.map((k) => [k, registry[k][field]]));
const privateServices = Object.fromEntries(
  providers.filter((k) => registry[k].loginService).map((k) => [registry[k].loginService, k])
);
function allowedProviders(map, role) {
  return providers.filter((k) => map["push_" + k] === "true" && registry[k].roles.includes(role));
}
// Exclude rotating credentials from the target rate limit. Both ntfy forms
// must consume the same budget when they address the same public topic.
function recipientParts(key, fields) {
  if (isCustom(key)) {
    const endpoint = new URL("https://" + fields.url.slice(fields.url.indexOf("://") + 3));
    return [key, endpoint.host, endpoint.pathname.slice(1)];
  }
  const prefix = key === "ntfy" ? ["ntfys", "ntfy.sh"] : [key];
  return [...prefix, ...registry[key].recipientFields.map((name) => fields[name])];
}
module.exports = {
  registry,
  providers,
  privateServices,
  providerFields: project("fields"),
  providerNames: project("displayName"),
  personalTiers: project("tier"),
  isCustom,
  allowedProviders,
  recipientParts,
  TELEGRAM_BOT_TOKEN_PATTERN,
  TELEGRAM_PRIVATE_CHAT_ID_PATTERN,
};
