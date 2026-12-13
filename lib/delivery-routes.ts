import "server-only";
import { createHmac, scryptSync } from "node:crypto";
import { getConfigEncryptionSecret } from "./crypto";
import { configuredCloudflare, emailConfig, smsConfig } from "./delivery-config";
import { gatewayConfig, gatewayRequest, smsProvider } from "./apprise/gateways";
import { resolveFreshTelegramAndAppriseConfig } from "./apprise/telegram";
import { allowedProviders } from "./apprise/personal-providers";
import { recipientTiers } from "./notifications/channels";

type Settings = Record<string, string>;

// Compare effective values, not randomized ciphertext. These digests never leave the server.
function fingerprint(...values: unknown[]) {
  const salt = createHmac("sha256", getConfigEncryptionSecret())
    .update("auth:delivery:salt:v1")
    .digest();
  return scryptSync(JSON.stringify(["auth:delivery:v1", ...values]), salt, 32).toString("hex");
}

export function supportsDestination(map: Settings, service: string, destination: string) {
  if (service === "signal" || (service === "sms" && smsProvider(map) === "apprise"))
    return /^\+[1-9]\d{6,14}$/.test(destination);
  return true;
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
    smtp.host?.trim() && smtp.port > 0 && smtp.port <= 65535 && (!smtp.user || smtp.pass)
      ? { ...smtp, pass: smtp.user ? smtp.pass : undefined }
      : null;
  // Account mail is independent of the guest notification toggle.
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
  } else {
    const primary = configuredCloudflare(mail);
    if (primary || fallback) routes.email = route("mail", primary, fallback, from);
    else if (mail.provider === "console" && process.env.NODE_ENV !== "production")
      routes.email = route("console");
  }

  if (map.sms_enabled !== "false") {
    if (smsProvider(map) === "apprise") {
      const gateway = await gatewayConfig("sms", map);
      if (gateway) routes.sms = route("apprise", gateway);
    } else {
      const twilio = smsConfig(map);
      if (twilio.sid.trim() && twilio.token.trim() && twilio.phone.trim())
        routes.sms = route("twilio", twilio);
    }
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
