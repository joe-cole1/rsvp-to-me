import { registry, type ProviderKey } from "./personal-providers";

// Match the complete input before any URL normalization. Never return the
// input itself for reviewed providers or forward it to the transport.
const patterns: Partial<Record<ProviderKey, { pattern: RegExp; names: string[] }>> = {
  gchat: {
    pattern: /^gchat:\/\/([^/]+)\/([^/]+)\/([^/]+)$/,
    names: ["space", "chatKey", "chatToken"],
  },
  prowl: { pattern: /^prowl:\/\/([^/]+)$/, names: ["prowlKey"] },
  discord: {
    pattern: /^(?:https:\/\/discord(?:app)?\.com\/api\/webhooks\/|discord:\/\/)([^/]+)\/([^/]+)$/,
    names: ["webhookId", "webhookToken"],
  },
  slack: {
    pattern: /^(?:https:\/\/hooks\.slack\.com\/services\/|slack:\/\/)([^/]+)\/([^/]+)\/([^/]+)$/,
    names: ["tokenA", "tokenB", "tokenC"],
  },
  ntfy: {
    pattern: /^(?:https:\/\/|ntfys:\/\/(?:(tk_[\w-]+)@)?)ntfy\.sh\/([^/]+)$/,
    names: ["token", "topic"],
  },
  pushover: {
    pattern: /^pover:\/\/([^@]+)@([^/]+)\/([^/]+)$/,
    names: ["userKey", "apiToken", "device"],
  },
  pushbullet: { pattern: /^pbul:\/\/([^/]+)\/([^/]+)$/, names: ["accessToken", "deviceId"] },
  telegram: { pattern: /^tgram:\/\/([^/]+)\/([^/]+)$/, names: ["botToken", "chatId"] },
};
// Google shows the webhook as an HTTPS URL whose query holds the key and token. Accept that
// exact shape only, so any other query or encoded character is still rejected below.
function normalizeGoogleChat(raw: string) {
  const webhook =
    /^https:\/\/chat\.googleapis\.com\/v1\/spaces\/([\w-]+)\/messages\?key=([\w-]+)&token=([\w-]+(?:=|%3D){0,2})$/i.exec(
      raw
    );
  return (webhook ? `gchat://${webhook[1]}/${webhook[2]}/${webhook[3]}` : raw).replace(
    /(?:%3D){1,2}$/i,
    (padding) => "=".repeat(padding.length / 3)
  );
}
export function parseDestination(
  provider: ProviderKey,
  input: string
): Record<string, string> | null {
  const raw = provider === "gchat" ? normalizeGoogleChat(input) : input;
  if (raw.length > 2048 || /[\s,%?#\\]/.test(raw)) return null;
  const d = registry[provider];
  if (d.patterns.url) {
    const m = d.patterns.url.exec(raw);
    return m && m[1] === provider
      ? { url: provider + "://" + (m[2] ?? "") + m[3] + "/" + m[4] }
      : null;
  }
  const spec = patterns[provider];
  if (!spec) return null;
  const groups = spec.pattern.exec(raw);
  if (!groups) return null;
  const fields: Record<string, string> = {};
  for (const [index, name] of spec.names.entries()) {
    const value = groups[index + 1];
    if (!value && provider === "ntfy" && name === "token") continue;
    if (!value || !d.patterns[name].test(value) || /^all_devices$/i.test(value)) return null;
    fields[name] = value;
  }
  return fields;
}
