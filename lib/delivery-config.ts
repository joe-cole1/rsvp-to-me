import "server-only";
import { decryptConfig } from "./crypto";
import { isSafeWorkerUrl } from "./worker-email";
import { smsProvider } from "./apprise/gateways";

const CLOUDFLARE_API_ORIGIN = "https://api.cloudflare.com";
const CLOUDFLARE_ACCOUNT_ID = /^[0-9a-f]{32}$/i;

/**
 * The Cloudflare Email REST send endpoint for an account, or `null` when the
 * value is not a Cloudflare account ID (32 hexadecimal characters). Every
 * `cloudflare_api` request URL is built here, so an administrator-supplied ID
 * can never add path segments, a query or a fragment to the request.
 */
export function cloudflareApiSendUrl(accountId: string | undefined): string | null {
  const id = accountId?.trim() ?? "";
  if (!CLOUDFLARE_ACCOUNT_ID.test(id)) return null;
  return `${CLOUDFLARE_API_ORIGIN}/client/v4/accounts/${id.toLowerCase()}/email/sending/send`;
}

export function emailConfig(configMap: Record<string, string>) {
  const from = configMap.email_from || process.env.EMAIL_FROM || "RSVP to Me <noreply@example.com>";

  let provider =
    configMap.email_provider || (process.env.EMAIL_PROVIDER === "apprise" ? "apprise" : "");
  if (!provider) {
    if (process.env.CLOUDFLARE_WORKER_EMAIL_URL) {
      provider = "cloudflare";
    } else if (process.env.SMTP_HOST) {
      provider = "smtp";
    } else {
      provider = "console";
    }
  }

  const smtpHost = configMap.smtp_host || process.env.SMTP_HOST;
  const smtpPort = parseInt(configMap.smtp_port || process.env.SMTP_PORT || "587");
  const smtpSecure = (configMap.smtp_secure || process.env.SMTP_SECURE) === "true";
  const smtpUser = configMap.smtp_user || process.env.SMTP_USER;
  const smtpPass = decryptConfig(configMap.smtp_pass) || process.env.SMTP_PASS;

  const cfUrl = configMap.cloudflare_worker_email_url || process.env.CLOUDFLARE_WORKER_EMAIL_URL;
  const cfSecret =
    decryptConfig(configMap.cloudflare_worker_api_secret) ||
    process.env.CLOUDFLARE_WORKER_API_SECRET;
  const cfAccountId = configMap.cloudflare_account_id || process.env.CLOUDFLARE_ACCOUNT_ID;
  const cfApiToken =
    decryptConfig(configMap.cloudflare_api_token) || process.env.CLOUDFLARE_API_TOKEN;

  return {
    provider,
    from,
    smtp: {
      host: smtpHost,
      port: smtpPort,
      secure: smtpSecure,
      user: smtpUser,
      pass: smtpPass,
    },
    cloudflare: {
      url: cfUrl,
      secret: cfSecret,
      accountId: cfAccountId,
      apiToken: cfApiToken,
    },
  };
}

export function configuredCloudflare(config: ReturnType<typeof emailConfig>) {
  const {
    provider,
    cloudflare: { url, secret, accountId, apiToken },
  } = config;
  if (provider === "cloudflare" && url && secret && isSafeWorkerUrl(url))
    return { provider, url, secret } as const;
  if (provider === "cloudflare_api" && apiToken && cloudflareApiSendUrl(accountId))
    return { provider, accountId, apiToken } as const;
  return null;
}

export function twilioToken(map: Record<string, string>) {
  return map.twilio_auth_token
    ? decryptConfig(map.twilio_auth_token)
    : process.env.TWILIO_AUTH_TOKEN || "";
}

export function smsConfig(map: Record<string, string>) {
  return {
    sid: map.twilio_account_sid || process.env.TWILIO_ACCOUNT_SID || "",
    token: twilioToken(map),
    phone: map.twilio_phone_number || process.env.TWILIO_PHONE_NUMBER || "",
    apprise: smsProvider(map) === "apprise",
  };
}
