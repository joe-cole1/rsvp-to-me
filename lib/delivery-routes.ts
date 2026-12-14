import "server-only";
import { configDigest } from "./crypto";
import { configuredCloudflare, emailConfig, smsConfig } from "./delivery-config";
import { supportsDestinationSync } from "./delivery-policy.cjs";
import { gatewayConfig, gatewayRequest } from "./apprise/gateways";
import { resolveFreshTelegramAndAppriseConfig } from "./apprise/telegram";
import { allowedProviders } from "./apprise/personal-providers";
import { recipientTiers } from "./notifications/channels";

type Settings = Record<string, string>;

// Compare effective values, not randomized ciphertext. These digests never leave the server.
function fingerprint(...values: unknown[]) {
  return configDigest("auth:delivery:v1", ...values);
}

export function supportsDestination(map: Settings, service: string, destination: string) {
  return supportsDestinationSync(map, process.env, service, destination);
}

// This is a local configuration check. It never probes a provider or holds a lock across I/O.
export async function deliveryRoutes(
  map: Settings,
  fingerprintRoutes = true
): Promise<Record<string, string>> {
  const route = (...values: unknown[]) => (fingerprintRoutes ? fingerprint(...values) : "1");
  const routes: Settings = {};
  const { telegramConfig: bot, appriseConfig: api } =
    await resolveFreshTelegramAndAppriseConfig(map);
  const mail = emailConfig(map);
  const { smtp, from } = mail;
  const fallback =
    smtp.host?.trim() &&
    Number.isInteger(smtp.port) &&
    smtp.port > 0 &&
    smtp.port <= 65535 &&
    (!smtp.user || smtp.pass)
      ? { ...smtp, pass: smtp.user ? smtp.pass : undefined }
      : null;

  // Account mail is independent of the guest notification toggle.
  // Retired/invalid selections stay unavailable and never auto-promote dormant fallback SMTP.
  if (mail.provider === "apprise") {
    const gateway = await gatewayConfig("email", map);
    if (gateway) {
      try {
        // The sender must also be representable by the single-recipient gateway.
        gatewayRequest("email", gateway.raw, "check@example.test", "", {
          from,
          subject: "",
          html: "",
        });
        routes.email = route("apprise", gateway, from, fallback);
      } catch {
        // An unavailable Apprise gateway does not allow SMTP fallback.
      }
    }
  } else if (mail.provider === "cloudflare_api") {
    const primary = configuredCloudflare(mail);
    if (primary) routes.email = route("mail", primary, fallback, from);
  } else if (mail.provider === "smtp") {
    if (fallback) routes.email = route("mail", null, fallback, from);
  } else if (mail.provider === "console" && process.env.NODE_ENV !== "production") {
    routes.email = route("console");
  }

  if (map.sms_enabled !== "false" && smsConfig(map).apprise) {
    const gateway = await gatewayConfig("sms", map);
    if (gateway) routes.sms = route("apprise", gateway);
  }
  if (api.status !== "configured") return routes;
  if (map.signal_enabled !== "false" && map.signal_login !== "false") {
    const signal = await gatewayConfig("signal", map);
    if (signal) routes.signal = route("signal", signal);
  }
  // Rotating credentials on the same bot does not change chat ownership.
  if (map.telegram_login !== "false" && bot.status === "configured")
    routes.telegram = route("telegram", bot.botId, api);
  if (map.personal_login !== "false") {
    for (const provider of allowedProviders(map, "ADMIN")) {
      if (recipientTiers[provider] !== "private") continue;
      const service = provider === "telegram" ? "personal_telegram" : provider;
      routes[service] = route("personal", service, api);
    }
  }
  return routes;
}
