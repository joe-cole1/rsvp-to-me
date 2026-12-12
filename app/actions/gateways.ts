"use server";
import {
  appriseRoutes,
  disable,
  lockLoginConfig,
  setLoginConfig,
  lockoutCount,
  personalServices,
} from "@/lib/login-controls";
import { z } from "zod";
import { assertAdmin } from "@/lib/auth-guards";
import { db } from "@/lib/db";
import { config } from "@/lib/login-methods";
import { resolveAppriseConfig } from "@/lib/apprise/config";
import { gatewayKey, gateways, sealGateway, sendGateway } from "@/lib/apprise/gateways";
import { providers } from "@/lib/apprise/personal-providers";
import { getRequestTranslator } from "@/i18n/server";
import { createTransportContext } from "@/lib/notifications/transport";
import { rateLimit } from "@/lib/rateLimit";
import { logger, safeErrorFields } from "@/lib/logger";
const operation = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("save"),
    channel: z.enum(gateways),
    url: z.string().trim().max(2048),
  }),
  z.strictObject({
    type: z.literal("test"),
    channel: z.enum(["sms", "signal", "whatsapp"]),
    to: z.string().regex(/^\+[1-9]\d{6,14}$/),
  }),
  z.strictObject({ type: z.literal("allow"), provider: z.enum(providers), enabled: z.boolean() }),
  z.strictObject({ type: z.literal("sms"), value: z.enum(["twilio", "apprise"]) }),
]);
export async function configureGateway(raw: unknown) {
  const admin = await assertAdmin();
  try {
    const op = operation.parse(raw);
    if (op.type === "test") {
      if (!(await rateLimit("gateway-test:" + admin.userId, 10, 600)).success) return false;
      const t = await getRequestTranslator();
      const result = await sendGateway({
        channel: op.channel,
        to: op.to,
        body: t("Ui.Notifications.testNotice"),
        category: "admin_test",
        context: createTransportContext(),
        authorize: async () => !!(await assertAdmin()),
      });
      return result.status === "accepted";
    }
    const key =
      op.type === "save"
        ? gatewayKey(op.channel)
        : op.type === "sms"
          ? "sms_provider"
          : "push_" + op.provider;
    if (op.type === "save") {
      return await db.$transaction(async (tx) => {
        await lockLoginConfig(tx);
        if (!op.url) {
          await disable(tx, await appriseRoutes(tx, op.channel));
          await tx.systemConfig.deleteMany({ where: { key } });
          return true;
        }
        const api = await resolveAppriseConfig(await config(tx));
        if (api.status !== "configured") return false;
        const value = sealGateway(op.channel, op.url, api.url);
        await tx.systemConfig.upsert({ where: { key }, create: { key, value }, update: { value } });
        return true;
      });
    }
    if (op.type === "sms") return await setLoginConfig(key, op.value, ["sms"]);
    return await setLoginConfig(key, String(op.enabled), [
      op.provider === "telegram" ? "personal_telegram" : op.provider,
    ]);
  } catch (error) {
    logger.warn("apprise.gateway_failed", safeErrorFields(error));
    return false;
  }
}

export async function impact(service: string, scope?: "gateway") {
  await assertAdmin();
  if (scope === "gateway")
    return lockoutCount(await appriseRoutes(db, z.enum(gateways).parse(service)));
  return lockoutCount(
    service === "personal"
      ? personalServices
      : service === "apprise"
        ? await appriseRoutes()
        : [service]
  );
}
export async function allowLogin(service: string, enabled: boolean) {
  await assertAdmin();
  if (!["personal", "signal", "telegram"].includes(service) || typeof enabled !== "boolean")
    return false;
  return setLoginConfig(
    service + "_login",
    String(enabled),
    service === "personal" ? personalServices : [service]
  );
}
