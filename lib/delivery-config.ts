import "server-only";
import { decryptConfig } from "./crypto";
import {
  cloudflareApiSendUrl as policyCloudflareApiSendUrl,
  resolveEffectiveEmailProvider,
  resolveEffectiveSmsProvider,
  resolveSmtpConfig,
} from "./delivery-policy.cjs";

export const cloudflareApiSendUrl = policyCloudflareApiSendUrl;

export function emailConfig(configMap: Record<string, string>) {
  const from = (
    configMap.email_from ||
    process.env.EMAIL_FROM ||
    "RSVP to Me <noreply@example.com>"
  ).trim();
  const selection = resolveEffectiveEmailProvider(configMap, process.env);

  const smtp = resolveSmtpConfig(configMap);

  const cfAccountId = configMap.cloudflare_account_id || process.env.CLOUDFLARE_ACCOUNT_ID;
  const cfApiToken = configMap.cloudflare_api_token
    ? decryptConfig(configMap.cloudflare_api_token)
    : process.env.CLOUDFLARE_API_TOKEN;

  return {
    provider: selection.provider,
    selection,
    from,
    smtp,
    cloudflare: {
      accountId: cfAccountId,
      apiToken: cfApiToken,
    },
  };
}

export function configuredCloudflare(config: ReturnType<typeof emailConfig>) {
  const {
    provider,
    cloudflare: { accountId, apiToken },
  } = config;
  const trimmedAccountId = accountId?.trim() ?? "";
  if (provider === "cloudflare_api" && apiToken && cloudflareApiSendUrl(trimmedAccountId)) {
    return { provider: "cloudflare_api" as const, accountId: trimmedAccountId, apiToken };
  }
  return null;
}

export function smsConfig(map: Record<string, string>) {
  const selection = resolveEffectiveSmsProvider(map, process.env);
  return {
    provider: selection.provider,
    selection,
    apprise: selection.provider === "apprise",
  };
}
