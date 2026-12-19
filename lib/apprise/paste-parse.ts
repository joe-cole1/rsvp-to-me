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
export function parseDestination(
  provider: ProviderKey,
  raw: string
): Record<string, string> | null {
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
