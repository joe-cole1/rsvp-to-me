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
  validateGateway,
} from "@/lib/apprise/gateways";
import { approvedOrigins } from "@/lib/apprise/provider-registry.cjs";
import { providers } from "@/lib/apprise/personal-providers";
import { getRequestTranslator } from "@/i18n/server";
import { createTransportContext } from "@/lib/notifications/transport";
import { rateLimit } from "@/lib/rateLimit";
import { logger, safeErrorFields } from "@/lib/logger";
import { configDigest, encryptConfig } from "@/lib/crypto";
import { hasCompleteSmtpCredentials, matchesEnvironmentSmtpHost } from "@/lib/delivery-policy.cjs";
import { refusalReason, SettingsRefusal, type SettingsRefusalReason } from "@/lib/settings-refusal";

const field = z.string().trim().max(2048);
const mask = "••••••••";
const operation = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("save"), channel: z.enum(gateways), url: field }),
  z.strictObject({ type: z.literal("origins"), value: z.string().max(8192) }),
  z.strictObject({ type: z.literal("allow"), provider: z.enum(providers), enabled: z.boolean() }),
  z.strictObject({ type: z.literal("sms"), value: z.literal("apprise") }),
  z.strictObject({
    type: z.literal("enabled"),
    service: z.enum(["sms", "signal", "telegram"]),
    enabled: z.boolean(),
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
      smtp_auth_mode: z.enum(["none", "credentials"]).optional(),
      smtp_user: field,
      smtp_pass: z.string().max(2048),
      cloudflare_account_id: field,
      cloudflare_api_token: field,
    }),
  }),
]);
type Change = z.infer<typeof operation>;
type EmailValues = Extract<Change, { type: "email" }>["values"];
type Settings = Record<string, string>;
type Admin = Awaited<ReturnType<typeof assertAdmin>>;

function applySmtpEmailConfig(before: Settings, after: Settings, values: EmailValues) {
  const submittedHost = values.smtp_host.trim().toLowerCase();
  const beforeHost = (before.smtp_host || "").trim().toLowerCase();
  const envHost = (process.env.SMTP_HOST || "").trim().toLowerCase();
  const envUser = (process.env.SMTP_USER || "").trim();
  const effectiveBeforeHost = beforeHost || envHost;
  const effectiveAfterHost = submittedHost || envHost;
  const sameEffectiveHost =
    Boolean(effectiveBeforeHost) && effectiveAfterHost === effectiveBeforeHost;
  const envHostMatches = matchesEnvironmentSmtpHost(before, effectiveAfterHost);
  const preserveKey = (key: "smtp_host" | "smtp_user" | "smtp_pass") => {
    if (before[key] === undefined) delete after[key];
    else after[key] = before[key];
  };
  const setSmtpHost = () => {
    if (!beforeHost && effectiveAfterHost === envHost) preserveKey("smtp_host");
    else after.smtp_host = values.smtp_host;
  };

  setSmtpHost();
  after.smtp_port = values.smtp_port;
  after.smtp_secure = values.smtp_secure;

  const mode = values.smtp_auth_mode;
  const user = values.smtp_user;
  const rawPass = values.smtp_pass;

  if (mode === "none") {
    if (user || rawPass) throw new SettingsRefusal("incompleteSmtpAuth");
    after.smtp_auth_mode = "none";
    after.smtp_user = "";
    after.smtp_pass = "";
    return;
  }

  if (!user && !rawPass) {
    if (mode === "credentials") throw new SettingsRefusal("incompleteSmtpAuth");
    if (before.smtp_auth_mode === "none") {
      after.smtp_auth_mode = "none";
      after.smtp_user = "";
      after.smtp_pass = "";
      return;
    }
    if (
      !before.smtp_auth_mode &&
      !before.smtp_user &&
      !before.smtp_pass &&
      Boolean(process.env.SMTP_USER || process.env.SMTP_PASS)
    ) {
      if (!hasCompleteSmtpCredentials(envUser, process.env.SMTP_PASS)) {
        throw new SettingsRefusal("incompleteSmtpAuth");
      }
      if (!envHostMatches) {
        throw new SettingsRefusal("reenterSmtpPassword");
      }
      delete after.smtp_auth_mode;
      preserveKey("smtp_user");
      preserveKey("smtp_pass");
      return;
    }
    if (before.smtp_auth_mode === "credentials" || before.smtp_user || before.smtp_pass) {
      throw new SettingsRefusal("incompleteSmtpAuth");
    }
    after.smtp_auth_mode = "none";
    after.smtp_user = "";
    after.smtp_pass = "";
    return;
  }

  if (!hasCompleteSmtpCredentials(user, rawPass)) {
    throw new SettingsRefusal("incompleteSmtpAuth");
  }

  if (rawPass !== mask) {
    if (!submittedHost) {
      throw new SettingsRefusal("reenterSmtpPassword");
    }
    after.smtp_host = values.smtp_host;
    after.smtp_auth_mode = "credentials";
    after.smtp_user = user;
    after.smtp_pass = encryptConfig(rawPass);
    return;
  }

  // Pin the confirmed host with the retained DB credentials so SMTP_HOST cannot move them.
  if (before.smtp_auth_mode !== "none" && before.smtp_pass) {
    if (!sameEffectiveHost || (!beforeHost && !submittedHost)) {
      throw new SettingsRefusal("reenterSmtpPassword");
    }
    after.smtp_host = values.smtp_host || before.smtp_host;
    after.smtp_auth_mode = "credentials";
    after.smtp_user = user;
    after.smtp_pass = before.smtp_pass;
    return;
  }

  if (!before.smtp_auth_mode && Boolean(process.env.SMTP_PASS)) {
    if (!envHostMatches) {
      throw new SettingsRefusal("reenterSmtpPassword");
    }
    delete after.smtp_auth_mode;
    if (!before.smtp_user && user === envUser) preserveKey("smtp_user");
    else after.smtp_user = user;
    preserveKey("smtp_pass");
    return;
  }

  throw new SettingsRefusal("incompleteSmtpAuth");
}

function applyCloudflareEmailConfig(before: Settings, after: Settings, values: EmailValues) {
  const beforeAccount = (before.cloudflare_account_id || "").trim().toLowerCase();
  const envAccount = (process.env.CLOUDFLARE_ACCOUNT_ID || "").trim().toLowerCase();
  const submittedAccount = values.cloudflare_account_id.trim().toLowerCase();
  const effectiveBeforeAccount = beforeAccount || envAccount;
  const effectiveAfterAccount = submittedAccount || envAccount;
  const sameEffectiveAccount =
    Boolean(effectiveBeforeAccount) && effectiveAfterAccount === effectiveBeforeAccount;

  if (!beforeAccount && effectiveAfterAccount === envAccount) {
    if (before.cloudflare_account_id === undefined) delete after.cloudflare_account_id;
    else after.cloudflare_account_id = before.cloudflare_account_id;
  } else {
    after.cloudflare_account_id = values.cloudflare_account_id;
  }

  if (values.cloudflare_api_token === "") {
    if (process.env.CLOUDFLARE_API_TOKEN) {
      if (before.cloudflare_api_token) {
        if (!envAccount || effectiveAfterAccount !== envAccount) {
          throw new SettingsRefusal("reenterCloudflareApiToken");
        }
        after.cloudflare_api_token = "";
      } else {
        if (!sameEffectiveAccount) {
          throw new SettingsRefusal("reenterCloudflareApiToken");
        }
        if (before.cloudflare_api_token === undefined) delete after.cloudflare_api_token;
        else after.cloudflare_api_token = before.cloudflare_api_token;
      }
      return;
    }
    after.cloudflare_api_token = "";
    return;
  }

  if (values.cloudflare_api_token !== mask) {
    if (!submittedAccount) {
      throw new SettingsRefusal("reenterCloudflareApiToken");
    }
    after.cloudflare_account_id = values.cloudflare_account_id;
    after.cloudflare_api_token = encryptConfig(values.cloudflare_api_token);
    return;
  }

  const hasSecret =
    Boolean(before.cloudflare_api_token) || Boolean(process.env.CLOUDFLARE_API_TOKEN);
  if (!hasSecret || !sameEffectiveAccount) {
    throw new SettingsRefusal("reenterCloudflareApiToken");
  }
  if (before.cloudflare_api_token === undefined) delete after.cloudflare_api_token;
  else after.cloudflare_api_token = before.cloudflare_api_token;
}

async function proposed(before: Settings, op: Change) {
  const after = { ...before };
  switch (op.type) {
    case "email": {
      after.email_provider = op.values.email_provider;
      after.email_from = op.values.email_from;

      if (op.values.email_provider === "smtp") {
        applySmtpEmailConfig(before, after, op.values);
      } else if (op.values.email_provider === "cloudflare_api") {
        applyCloudflareEmailConfig(before, after, op.values);
      }
      break;
    }
    case "sms":
      after.sms_provider = op.value;
      break;
    case "enabled":
      after[op.service + "_enabled"] = String(op.enabled);
      break;
    case "origins": {
      const origins = approvedOrigins(op.value);
      if (!origins) throw new SettingsRefusal("invalidOrigins");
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
        throw new SettingsRefusal("missingConfiguration");
      break;
    }
    case "save": {
      const key = gatewayKey(op.channel);
      if (!op.url) delete after[key];
      else {
        const api = await resolveAppriseConfig(before);
        if (api.status !== "configured") throw new SettingsRefusal("missingServer");
        if (!validateGateway(op.channel, op.url)) throw new SettingsRefusal("invalidGateway");
        after[key] = sealGateway(op.channel, op.url, api.url);
      }
      break;
    }
    case "apprise": {
      const fallback = process.env.APPRISE_API_URL?.trim() || "";
      const inherited = validateAppriseApiUrl(fallback);
      const next = validateAppriseApiUrl(op.url || fallback);
      if (!next.ok && (op.url || (op.auth && op.auth !== mask)))
        throw new SettingsRefusal("invalidServer");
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
        if (!encodeAppriseBasicAuth(op.auth).ok) throw new SettingsRefusal("invalidCredentials");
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
    try {
      recheckCapabilities(observation.api, await resolveAppriseConfig(before));
    } catch {
      // The server was replaced after it was probed, so the probe says nothing about it.
      throw new SettingsRefusal("settingsChanged");
    }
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
      throw new SettingsRefusal("providerUnavailable");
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

// Refusals carry a reason from a closed list, never the error's own text.
type Refused = {
  error: SettingsRefusalReason;
  blocked?: undefined;
  affected?: undefined;
  revision?: undefined;
  server?: undefined;
  smsProvider?: undefined;
};
function refused(error: unknown): Refused {
  const reason = refusalReason(error);
  logger.warn("apprise.gateway_failed", { ...safeErrorFields(error), reason });
  return { error: reason };
}

export async function previewDelivery(raw: unknown) {
  const admin = await assertAdmin();
  try {
    const op = operation.parse(raw);
    const observation = await observe(op);
    return await db.$transaction(
      async (tx) => {
        const { before, after } = await plan(tx, admin, op, observation);
        const { blocked, affected, revision } = await previewAuthChange(tx, before, after);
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
          error: undefined,
          blocked,
          affected,
          revision: revision + "." + signature(admin, op, revision),
          server,
          smsProvider: smsProvider(after),
        };
      },
      { timeout: 15000 }
    );
  } catch (error) {
    return refused(error);
  }
}

export async function configureGateway(
  raw: unknown,
  expected: string | undefined
): Promise<{ ok: true; error?: undefined } | { ok?: undefined; error: SettingsRefusalReason }> {
  const admin = await assertAdmin();
  try {
    const op = operation.parse(raw);
    if (typeof expected !== "string" || !/^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(expected))
      throw new SettingsRefusal("settingsChanged");
    const [revision, mac] = expected.split(".");
    if (signature(admin, op, revision) !== mac) throw new SettingsRefusal("settingsChanged");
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
    return { error: refused(error).error };
  }
  revalidatePath("/admin");
  return { ok: true };
}

export async function testGateway(raw: unknown) {
  const admin = await assertAdmin();
  const op = z
    .strictObject({
      channel: z.enum(["sms", "signal"]),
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
