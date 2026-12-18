export const providerFields = {
  discord: ["webhookId", "webhookToken"],
  pushover: ["userKey", "apiToken", "device"],
  ntfy: ["topic", "token"],
  slack: ["tokenA", "tokenB", "tokenC"],
  pushbullet: ["accessToken", "deviceId"],
  telegram: ["botToken", "chatId"],
  barks: ["url"],
  ntfys: ["url"],
} as const;
export type ProviderKey = keyof typeof providerFields;
export const providerNames: Record<ProviderKey, string> = {
  discord: "Discord",
  pushover: "Pushover",
  ntfy: "ntfy.sh",
  slack: "Slack",
  pushbullet: "Pushbullet",
  telegram: "Telegram Bot",
  barks: "Bark (HTTPS)",
  ntfys: "ntfy (HTTPS)",
};
export const providers = Object.keys(providerFields) as ProviderKey[];
export function isCustom(key: string) {
  return key === "barks" || key === "ntfys";
}
export const WHATSAPP_TEMPLATE_LANGUAGES = ["en_US", "de_DE", "es_ES", "nl_NL"] as const;
export type WhatsAppTemplateLanguage = (typeof WHATSAPP_TEMPLATE_LANGUAGES)[number];

export function allowedProviders(map: Record<string, string>, role: string) {
  return providers.filter(
    (key) =>
      map["push_" + key] === "true" &&
      (role === "ADMIN" || ((role === "HOST" || role === "GUEST") && !isCustom(key)))
  );
}
