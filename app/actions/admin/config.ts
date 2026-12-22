"use server";

import { serverSources } from "@/lib/apprise/capabilities";
import { revalidatePath } from "next/cache";
import { INSTALLATION_LOCALE_KEY, isLocale } from "@/i18n/config";
import { getInstallationLocale } from "@/i18n/installation";
import { getRequestTranslator } from "@/i18n/server";
import { assertAdmin } from "@/lib/auth-guards";
import { getSystemConfigMap } from "@/lib/config";
import { CONFIG_SECRET_KEYS } from "@/lib/config-secret-migration";
import { db } from "@/lib/db";
import {
  LEGACY_EMAIL_DB_KEYS,
  LEGACY_SMS_DB_KEYS,
  resolveEffectiveDeliveryDetails,
} from "@/lib/delivery-policy.cjs";

/**
 * What an unset key reads as in the admin form: its environment variable when it
 * has one, otherwise the shipped default. A stored value, even an empty one, wins.
 */
const UNSET_DEFAULTS: readonly (readonly [key: string, fallback: string, env?: string])[] = [
  ["open_registration", "false", "OPEN_REGISTRATION"],
  ["email_enabled", "true"],
  ["email_from", "RSVP to Me <noreply@example.com>", "EMAIL_FROM"],
  ["smtp_host", "", "SMTP_HOST"],
  ["smtp_port", "587", "SMTP_PORT"],
  ["smtp_secure", "false", "SMTP_SECURE"],
  ["smtp_user", "", "SMTP_USER"],
  ["smtp_pass", "", "SMTP_PASS"],
  ["cloudflare_account_id", "", "CLOUDFLARE_ACCOUNT_ID"],
  ["cloudflare_api_token", "", "CLOUDFLARE_API_TOKEN"],
  ["apprise_api_url", "", "APPRISE_API_URL"],
  ["apprise_api_auth", "", "APPRISE_API_AUTH"],
  ["telegram_bot_token", ""],
  ["telegram_bot_id", ""],
  ["telegram_bot_username", ""],
  ["telegram_enabled", "true"],
];

export async function getSystemConfig() {
  await assertAdmin();

  const configMap = { ...(await getSystemConfigMap()) };
  // Databases that ran an earlier v3 build may hold provider secrets. Never expose them.
  for (const key of Object.keys(configMap)) if (key.startsWith("oidc_")) delete configMap[key];

  // Never leak retired transport credentials or secrets to client payloads.
  const delivery = resolveEffectiveDeliveryDetails(configMap, process.env, {
    allowConsole: process.env.NODE_ENV !== "production",
  });
  for (const key of [...LEGACY_EMAIL_DB_KEYS, ...LEGACY_SMS_DB_KEYS]) {
    delete configMap[key];
  }

  // The effective installation language: a missing or unsupported value reads as English.
  configMap[INSTALLATION_LOCALE_KEY] = await getInstallationLocale();

  Object.assign(configMap, serverSources(configMap, delivery.appriseApi));
  if (!configMap.smtp_host && process.env.SMTP_HOST) {
    configMap.smtp_host = process.env.SMTP_HOST;
  }
  if (configMap.smtp_auth_mode === "none") {
    configMap.smtp_user = "";
    configMap.smtp_pass = "";
  } else if (configMap.smtp_auth_mode === "credentials") {
    configMap.smtp_user ??= "";
    configMap.smtp_pass ??= "";
  } else {
    if (!configMap.smtp_user && process.env.SMTP_USER) {
      configMap.smtp_user = process.env.SMTP_USER;
    }
    if (!configMap.smtp_pass && process.env.SMTP_PASS) {
      configMap.smtp_pass = process.env.SMTP_PASS;
    }
  }
  for (const [key, fallback, env] of UNSET_DEFAULTS) {
    if (!Object.hasOwn(configMap, key)) {
      configMap[key] = (env ? process.env[env] : undefined) ?? fallback;
    }
  }
  if (!Object.hasOwn(configMap, "sms_enabled")) {
    configMap["sms_enabled"] =
      delivery.smsSelection.provider === "apprise" &&
      !!(configMap.apprise_sms_url || process.env.APPRISE_SMS_URL)
        ? "true"
        : "false";
  }

  // Expose effective surviving email provider only (retired/invalid map to "").
  const emailProvider = delivery.emailSelection.provider;
  configMap["email_provider"] =
    emailProvider === "smtp" ||
    emailProvider === "cloudflare_api" ||
    emailProvider === "apprise" ||
    emailProvider === "console"
      ? emailProvider
      : "";

  configMap.sms_provider = delivery.smsSelection.provider === "apprise" ? "apprise" : "";
  // Mask sensitive values before returning to client/UI
  for (const secretKey of CONFIG_SECRET_KEYS) {
    if (configMap[secretKey]) {
      configMap[secretKey] = "••••••••";
    }
  }

  return configMap;
}

export async function updateSystemConfig(key: string, value: string) {
  await assertAdmin();

  // Delivery, retired, and sign-in settings cannot be written through generic config updates.
  if (
    key.startsWith("oidc_") ||
    key === "passkeys_enabled" ||
    key === "email_provider" ||
    key === "sms_provider" ||
    (LEGACY_EMAIL_DB_KEYS as readonly string[]).includes(key) ||
    (LEGACY_SMS_DB_KEYS as readonly string[]).includes(key)
  ) {
    throw new Error("Invalid configuration key");
  }
  if ((CONFIG_SECRET_KEYS as readonly string[]).includes(key) && value === "••••••••")
    return { success: true };
  if (key === "telegram_bot_token") throw new Error("Use the Telegram gateway settings.");
  if (key === "telegram_bot_id" || key === "telegram_bot_username")
    throw new Error("Telegram bot identity is derived automatically from the bot token.");
  if (key === INSTALLATION_LOCALE_KEY) {
    if (!isLocale(value)) {
      const tr = await getRequestTranslator();
      throw new Error(tr("Ui.Errors.Admin.unsupportedDefaultLanguage"));
    }
  } else if (
    !["email_enabled", "open_registration"].includes(key) ||
    !["true", "false"].includes(value)
  ) {
    throw new Error("Invalid configuration key");
  }
  await db.systemConfig.upsert({
    where: { key },
    update: { value },
    create: { key, value },
  });

  revalidatePath("/admin");
  return { success: true };
}
