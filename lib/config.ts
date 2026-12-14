import { cache } from "react";
import { db } from "@/lib/db";

export type ChannelConfig = {
  email: boolean;
  sms: boolean;
  signal?: boolean;
  whatsappInvite?: boolean;
};

export const getSystemConfigMap = cache(async (): Promise<Record<string, string>> => {
  const rows = await db.systemConfig.findMany();
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
});

/** Uncached system config read for post-queue / post-IO authorization rechecks. */
export async function getFreshSystemConfigMap(): Promise<Record<string, string>> {
  const rows = await db.systemConfig.findMany();
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

import { resolveEffectiveDeliveryDetails } from "@/lib/delivery-policy.cjs";

export const getChannelConfig = cache(async (): Promise<ChannelConfig> => {
  const map = await getSystemConfigMap();
  const emailEnabled = map["email_enabled"] !== "false";
  const delivery = resolveEffectiveDeliveryDetails(map, process.env, {
    allowConsole: process.env.NODE_ENV !== "production",
  });
  const smsEnabled =
    map["sms_enabled"] !== undefined
      ? map["sms_enabled"] === "true"
      : delivery.smsSelection.provider === "apprise" &&
        !!(map.apprise_sms_url || process.env.APPRISE_SMS_URL);
  const appriseConfigured = !!(map.apprise_api_url?.trim() || process.env.APPRISE_API_URL?.trim());
  const whatsappInvite =
    appriseConfigured &&
    map.whatsapp_enabled !== "false" &&
    !!map.apprise_whatsapp_url &&
    /^[a-z0-9_]{1,512}$/.test(map.whatsapp_template_invitation?.trim() ?? "");

  return {
    email: emailEnabled,
    sms: smsEnabled,
    ...(map.apprise_signal_url && map.signal_enabled !== "false" ? { signal: true } : {}),
    ...(whatsappInvite ? { whatsappInvite: true } : {}),
  };
});

export const isChannelEnabled = async (channel: "email" | "sms"): Promise<boolean> => {
  const cfg = await getChannelConfig();
  return channel === "email" ? cfg.email : cfg.sms;
};
