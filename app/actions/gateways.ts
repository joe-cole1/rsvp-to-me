"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { getFreshSystemConfigMap } from "@/lib/config";
import {
  getAppriseCapabilities,
  available,
  invalidateCapabilities,
  recheckCapabilities,
  serverSources,
} from "@/lib/apprise/capabilities";
import { registry } from "@/lib/apprise/personal-providers";
import { gatewayConfig as effectiveGateway } from "@/lib/apprise/gateways";
import { lockAndRecheckAdmin } from "@/app/actions/admin/session";
import { assertAdmin } from "@/lib/auth-guards";
import { db } from "@/lib/db";
import { config, services, starts, type Tx } from "@/lib/login-methods";
import { applyAuthChange, previewAuthChange } from "@/lib/method-policy";
import {
  encodeAppriseBasicAuth,
  resolveAppriseConfig,
  validateAppriseApiUrl,
} from "@/lib/apprise/config";
import {
  gatewayKey,
  gateways,
  sealGateway,
  sendGateway,
  smsProvider,
} from "@/lib/apprise/gateways";
import { approvedOrigins } from "@/lib/apprise/provider-registry.cjs";
import { providers } from "@/lib/apprise/personal-providers";
import {
  WHATSAPP_TEMPLATE_LANGUAGES,
  WHATSAPP_TEMPLATE_NAME_PATTERN,
} from "@/lib/apprise/builders";
import { getRequestTranslator } from "@/i18n/server";
import { createTransportContext } from "@/lib/notifications/transport";
import { rateLimit } from "@/lib/rateLimit";
import { logger, safeErrorFields } from "@/lib/logger";
import { configDigest, encryptConfig } from "@/lib/crypto";
import { CONFIG_SECRET_KEYS } from "@/lib/config-secret-migration";

const field = z.string().trim().max(2048);
const templateField = z
  .string()
  .trim()
  .max(512)
  .refine((v) => v === "" || WHATSAPP_TEMPLATE_NAME_PATTERN.test(v));
const mask = "••••••••";
const operation = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("save"), channel: z.enum(gateways), url: field }),
  z.strictObject({ type: z.literal("origins"), value: z.string().max(8192) }),
  z.strictObject({ type: z.literal("allow"), provider: z.enum(providers), enabled: z.boolean() }),
  z.strictObject({ type: z.literal("sms"), value: z.literal("apprise") }),
  z.strictObject({
    type: z.literal("enabled"),
    service: z.enum(["sms", "signal", "telegram", "whatsapp"]),
    enabled: z.boolean(),
  }),
  z.strictObject({
    type: z.literal("whatsapp_templates"),
    values: z.strictObject({
      whatsapp_template_lang_mode: z.enum(["recipient", "fixed"]),
      whatsapp_template_lang: z.enum(WHATSAPP_TEMPLATE_LANGUAGES),
      whatsapp_template_invitation: templateField,
      whatsapp_template_confirmation: templateField,
      whatsapp_template_approval: templateField,
      whatsapp_template_updates: templateField,
      whatsapp_template_reminders: templateField,
      whatsapp_template_host_alerts: templateField,
      whatsapp_template_test: templateField,
    }),
  }),
  z.strictObject({
    type: z.literal("login"),
    service: z.enum(["personal", "signal", "telegram"]),
    enabled: z.boolean(),
  }),
  z.strictObject({ type: z.literal("apprise"), url: field, auth: z.string().max(2048) }),
  z.strictObject({
    type: z.literal("email"),
    values: z.strictObject({
      email_provider: z.enum(["console", "smtp", "cloudflare_api", "apprise"]),
      email_from: field,
      smtp_host: field,
      smtp_port: field,
      smtp_secure: z.enum(["true", "false"]),
      smtp_user: field,
      smtp_pass: field,
      cloudflare_account_id: field,
      cloudflare_api_token: field,
    }),
  }),
]);
type Change = z.infer<typeof operation>;
type Settings = Record<string, string>;
type Admin = Awaited<ReturnType<typeof assertAdmin>>;

async function proposed(before: Settings, op: Change) {
  const after = { ...before };
  switch (op.type) {
    case "email":
      for (const [key, value] of Object.entries(op.values)) {
        if ((CONFIG_SECRET_KEYS as readonly string[]).includes(key)) {
          if (value !== mask) after[key] = encryptConfig(value);
        } else after[key] = value;
      }
      break;
    case "sms":
      after.sms_provider = op.value;
      break;
    case "enabled":
      after[op.service + "_enabled"] = String(op.enabled);
      break;
    case "whatsapp_templates":
      for (const [key, value] of Object.entries(op.values)) {
        if (value === "") delete after[key];
        else after[key] = value;
      }
      break;
    case "origins": {
      const origins = approvedOrigins(op.value);
      if (!origins) throw new Error("invalidDestination");
      after.apprise_trusted_origins = origins.join(" ");
      break;
    }
    case "allow":
      after["push_" + op.provider] = String(op.enabled);
      break;
    case "login": {
      after[op.service + "_login"] = String(op.enabled);
      if (
        op.enabled &&
        !(await services(after)).some((s) =>
          op.service === "personal" ? !starts(s) : s === op.service
        )
      )
        throw new Error("Missing configuration");
      break;
    }
    case "save": {
      const key = gatewayKey(op.channel);
      if (!op.url) delete after[key];
      else {
        const api = await resolveAppriseConfig(before);
        if (api.status !== "configured") throw new Error("Missing configuration");
        after[key] = sealGateway(op.channel, op.url, api.url);
      }
      break;
    }
    case "apprise": {
      const fallback = process.env.APPRISE_API_URL?.trim() || "";
      const inherited = validateAppriseApiUrl(fallback);
      const next = validateAppriseApiUrl(op.url || fallback);
      if (!next.ok && (op.url || (op.auth && op.auth !== mask))) throw new Error("Invalid server");
      const previous = validateAppriseApiUrl(before.apprise_api_url?.trim() || fallback);
      // Saving credentials alone must not pin an inherited server. The auth
      // binding still names the exact server that may receive the credential.
      if (next.ok && (!inherited.ok || next.url !== inherited.url))
        after.apprise_api_url = next.url;
      else delete after.apprise_api_url;
      const bound = validateAppriseApiUrl(before.apprise_api_auth_url || "");
      if (
        !next.ok ||
        !op.auth ||
        (op.auth === mask &&
          (!previous.ok ||
            previous.url !== next.url ||
            (before.apprise_api_auth && (!bound.ok || bound.url !== next.url))))
      ) {
        delete after.apprise_api_auth;
        delete after.apprise_api_auth_url;
      } else if (op.auth !== mask) {
        if (!encodeAppriseBasicAuth(op.auth).ok) throw new Error("Invalid credentials");
        after.apprise_api_auth = encryptConfig(op.auth);
        after.apprise_api_auth_url = next.url;
      }
      break;
    }
  }
  return after;
}

// Read and revalidate the administrator and mutable state after obtaining the
// same exclusive configuration lock that proof and enrollment flows share.
async function observe(op: Change) {
  if (!(
    (op.type === "allow" && op.enabled) ||
    (op.type === "save" && op.url) ||
    (op.type === "enabled" && op.enabled) ||
    op.type === "sms" ||
    (op.type === "email" && op.values.email_provider === "apprise")
  ))
    return;
  const api = await resolveAppriseConfig(await getFreshSystemConfigMap());
  return { api, result: await getAppriseCapabilities(api) };
}
async function plan(
  tx: Tx,
  admin: Admin,
  op: Change,
  observation: Awaited<ReturnType<typeof observe>>
) {
  if (!(await lockAndRecheckAdmin(tx, admin))) throw new Error("Administrator session required");
  const before = await config(tx);
  const after = await proposed(before, op);
  if (observation) {
    recheckCapabilities(observation.api, await resolveAppriseConfig(before));
    const channel =
      op.type === "enabled"
        ? op.service
        : op.type === "sms" || op.type === "email"
          ? op.type
          : null;
    const scheme =
      op.type === "allow"
        ? registry[op.provider].schemas[0]
        : op.type === "save"
          ? op.url.split(":")[0]
          : channel === "telegram"
            ? "tgram"
            : channel
              ? (await effectiveGateway(channel, after))?.raw.split(":")[0]
              : null;
    if (scheme && available(observation.result, scheme) === "unavailable_on_server")
      throw new Error("providerUnavailable");
  }
  return { before, after };
}

function signature(admin: Admin, op: Change, revision: string) {
  return configDigest(
    "delivery-change",
    admin.userId,
    admin.sessionId ?? "",
    JSON.stringify(op),
    op.type === "apprise" ? (process.env.APPRISE_API_URL ?? "") : "",
    revision
  );
}

export async function previewDelivery(raw: unknown) {
  const admin = await assertAdmin();
  try {
    const op = operation.parse(raw);
    const observation = await observe(op);
    return await db.$transaction(
      async (tx) => {
        const { before, after } = await plan(tx, admin, op, observation);
        const { blocked, revision } = await previewAuthChange(tx, before, after);
        const priorApi = op.type === "apprise" ? await resolveAppriseConfig(before) : null;
        const api = op.type === "apprise" ? await resolveAppriseConfig(after) : null;
        const server =
          op.type === "apprise"
            ? {
                url: api?.status === "configured" ? api.url : after.apprise_api_url || "",
                sources: serverSources(after, api!),
                hasAuth: api?.status === "configured" && !!api.authHeader,
                credentialsCleared:
                  priorApi?.status === "configured" &&
                  !!priorApi.authHeader &&
                  !(api?.status === "configured" && api.url === priorApi.url && api.authHeader),
              }
            : null;
        return {
          blocked,
          revision: revision + "." + signature(admin, op, revision),
          server,
          smsProvider: smsProvider(after),
        };
      },
      { timeout: 15000 }
    );
  } catch (error) {
    logger.warn("apprise.gateway_failed", safeErrorFields(error));
    return null;
  }
}

export async function configureGateway(raw: unknown, expected: string) {
  const admin = await assertAdmin();
  try {
    const op = operation.parse(raw);
    if (typeof expected !== "string" || !/^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(expected))
      return false;
    const [revision, mac] = expected.split(".");
    if (signature(admin, op, revision) !== mac) return false;
    const observation = await observe(op);
    await db.$transaction(
      async (tx) => {
        const { before, after } = await plan(tx, admin, op, observation);
        await applyAuthChange(tx, before, after, revision);
        const removed = Object.keys(before).filter((key) => !Object.hasOwn(after, key));
        if (removed.length) await tx.systemConfig.deleteMany({ where: { key: { in: removed } } });
        for (const [key, value] of Object.entries(after)) {
          if (before[key] !== value)
            await tx.systemConfig.upsert({
              where: { key },
              create: { key, value },
              update: { value },
            });
        }
      },
      { timeout: 15000 }
    );
    if (op.type === "apprise") invalidateCapabilities();
  } catch (error) {
    logger.warn("apprise.gateway_failed", safeErrorFields(error));
    return false;
  }
  revalidatePath("/admin");
  return true;
}

export async function testGateway(raw: unknown) {
  const admin = await assertAdmin();
  const op = z
    .strictObject({
      channel: z.enum(["sms", "signal", "whatsapp"]),
      to: z.string().regex(/^\+[1-9]\d{6,14}$/),
    })
    .safeParse(raw);
  if (!op.success || !(await rateLimit("gateway-test:" + admin.userId, 10, 600)).success)
    return false;
  const t = await getRequestTranslator();
  const result = await sendGateway({
    ...op.data,
    body: t("Ui.Notifications.testNotice"),
    category: "admin_test",
    context: createTransportContext(),
    authorize: async () => !!(await assertAdmin()),
  });
  return result.status === "accepted";
}
