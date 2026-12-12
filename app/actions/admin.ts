"use server";
import { logger, safeErrorFields } from "@/lib/logger";
import { deliveryErrorFields } from "@/lib/delivery-error";
import { logBackupFailure } from "@/lib/backup-error";
import { runBackup, listBackups, deleteBackup, getBackupKeepCount } from "@/lib/backup";

import { validPresetPresentation } from "@/lib/theme-preset-presentation";
import { getLibraryIconSummaries, areLibraryIconIdsKnown } from "@/lib/effect-catalog";
import { isLibraryIconIdShape } from "@/lib/effects";
import { getRequestLocale, getRequestTranslator } from "@/i18n/server";
import { INSTALLATION_LOCALE_KEY, isLocale } from "@/i18n/config";
import { getInstallationLocale } from "@/i18n/installation";

import { randomBytes } from "crypto";
import { db } from "@/lib/db";
import type { Prisma } from "@/app/generated/prisma/client";
import {
  ADMIN_PAGE_SIZE,
  adminPageSchema,
  adminUserFiltersSchema,
  type AdminUserFilters,
} from "@/lib/admin-pagination";
import { releaseUpload } from "@/lib/uploads";
import {
  scheduleUserDeletion,
  cancelUserDeletion,
  performImmediateUserDeletion,
} from "@/lib/account-deletion";
import { revalidatePath } from "next/cache";
import { encryptConfig, decryptConfig } from "@/lib/crypto";
import { hashToken } from "@/lib/hash";
import { sendWelcomeEmail } from "@/lib/email";
import { normalizePhone } from "@/lib/auth";
import {
  EMAIL_TEMPLATE_META,
  getEmailTemplateMeta,
  TEMPLATE_IDS,
  type TemplateId,
} from "@/emails/registry";
import { assertAdmin } from "@/lib/auth-guards";
import { isValidFontId } from "@/lib/fonts";
import { getSystemConfigMap } from "@/lib/config";
import { CONFIG_SECRET_KEYS } from "@/lib/config-secret-migration";
import { encodeAppriseBasicAuth, validateAppriseApiUrl } from "@/lib/apprise/config";
import type { DeliveryDiagnosticChannel } from "@/lib/delivery-diagnostics";

export async function getAdminStats() {
  await assertAdmin();

  const [totalUsers, totalEvents, totalRsvps, totalCheckIns, totalInviteCodes] = await Promise.all([
    db.user.count(),
    db.event.count(),
    db.rSVP.count(),
    db.checkIn.count(),
    db.hostInviteCode.count(),
  ]);

  return {
    totalUsers,
    totalEvents,
    totalRsvps,
    totalCheckIns,
    totalInviteCodes,
  };
}

export async function getAdminUsers(
  query: string = "",
  page = 1,
  rawFilters: AdminUserFilters = {}
) {
  page = adminPageSchema.parse(page);
  const filters = adminUserFiltersSchema.parse(rawFilters);
  await assertAdmin();

  const trimmedQuery = query.trim();
  const where: Prisma.UserWhereInput = {
    id: { not: "system" },
    ...(filters.role === "ALL" ? {} : { role: filters.role }),
    AND: [
      ...(trimmedQuery
        ? [
            {
              OR: [
                { name: { contains: trimmedQuery, mode: "insensitive" as const } },
                { email: { contains: trimmedQuery, mode: "insensitive" as const } },
                { phone: { contains: trimmedQuery } },
              ],
            },
          ]
        : []),
      ...(filters.status === "PENDING_DELETE" ? [{ deletionScheduledAt: { not: null } }] : []),
      ...(filters.status === "ACTIVE" ? [{ deletionScheduledAt: null, deletedAt: null }] : []),
      ...(filters.status === "DELETED" ? [{ deletedAt: { not: null } }] : []),
    ],
  };
  const users = await db.user.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    skip: (page - 1) * ADMIN_PAGE_SIZE,
    take: ADMIN_PAGE_SIZE + 1,
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      role: true,
      createdAt: true,
      deletedAt: true,
      deletionRequestedAt: true,
      deletionScheduledAt: true,
      _count: {
        select: {
          events: true,
          rsvps: true,
        },
      },
    },
  });

  return { items: users.slice(0, ADMIN_PAGE_SIZE), page, hasMore: users.length > ADMIN_PAGE_SIZE };
}

export async function updateUserRole(userId: string, role: "GUEST" | "HOST" | "ADMIN") {
  const tr = await getRequestTranslator();

  const session = await assertAdmin();
  if (userId === session.userId) {
    throw new Error(tr("Ui.Errors.Admin.youCannotChangeYourOwnAdminRole"));
  }
  if (userId === "system") {
    throw new Error(tr("Ui.Errors.Admin.youCannotChangeTheRoleOfTheSystemUser"));
  }

  await db.user.update({
    where: { id: userId },
    data: { role },
  });

  revalidatePath("/admin");
  return { success: true };
}

export async function deleteUserAccount(userId: string) {
  const tr = await getRequestTranslator();

  const session = await assertAdmin();
  if (userId === session.userId) {
    throw new Error(tr("Ui.Errors.Admin.youCannotDeleteYourOwnAdminAccount"));
  }
  if (userId === "system") {
    throw new Error(tr("Ui.Errors.Admin.youCannotDeleteTheSystemUser"));
  }

  const result = await scheduleUserDeletion(userId);

  revalidatePath("/admin");
  return result;
}

export async function getAdminEvents(query: string = "", page = 1) {
  page = adminPageSchema.parse(page);
  await assertAdmin();

  const trimmedQuery = query.trim();

  const events = await db.event.findMany({
    where: trimmedQuery
      ? {
          OR: [
            { title: { contains: trimmedQuery, mode: "insensitive" } },
            { slug: { contains: trimmedQuery, mode: "insensitive" } },
            { host: { name: { contains: trimmedQuery, mode: "insensitive" } } },
            { host: { email: { contains: trimmedQuery, mode: "insensitive" } } },
          ],
        }
      : {},
    orderBy: [{ startAt: "desc" }, { id: "asc" }],
    skip: (page - 1) * ADMIN_PAGE_SIZE,
    take: ADMIN_PAGE_SIZE + 1,
    include: {
      host: {
        select: {
          name: true,
          email: true,
        },
      },
      _count: {
        select: {
          rsvps: true,
        },
      },
    },
  });

  return {
    page,
    hasMore: events.length > ADMIN_PAGE_SIZE,
    items: events.slice(0, ADMIN_PAGE_SIZE).map((e) => ({
      id: e.id,
      title: e.title,
      slug: e.slug,
      startAt: e.startAt,
      status: e.status,
      visibility: e.visibility,
      rsvpEnabled: e.rsvpEnabled,
      hostName: e.host.name ?? e.host.email?.split("@")[0] ?? "Unknown",
      hostEmail: e.host.email ?? "",
      rsvpCount: e._count.rsvps,
    })),
  };
}

export async function deleteEventAdmin(eventId: string) {
  await assertAdmin();

  const event = await db.event.delete({ where: { id: eventId }, include: { theme: true } });
  await releaseUpload(event.theme?.coverImageUrl);

  revalidatePath("/admin");
  return { success: true };
}

export async function getInviteCodes() {
  await assertAdmin();

  return db.hostInviteCode.findMany({
    orderBy: { createdAt: "desc" },
  });
}

export async function createInviteCode(data: {
  code: string;
  maxUses?: number | null;
  expiresAt?: Date | null;
  note?: string | null;
}) {
  const tr = await getRequestTranslator();

  await assertAdmin();

  const code = data.code.trim();
  if (!code) throw new Error(tr("Ui.Errors.Admin.inviteCodeCannotBeEmpty"));

  const existing = await db.hostInviteCode.findUnique({ where: { code } });
  if (existing) throw new Error(tr("Ui.Errors.Admin.anInviteCodeWithThisTextAlreadyExists"));

  const newCode = await db.hostInviteCode.create({
    data: {
      code,
      maxUses: data.maxUses ?? null,
      expiresAt: data.expiresAt ?? null,
      note: data.note ?? null,
    },
  });

  revalidatePath("/admin");
  return { success: true, code: newCode };
}

export async function revokeInviteCode(id: string) {
  await assertAdmin();

  await db.hostInviteCode.delete({ where: { id } });

  revalidatePath("/admin");
  return { success: true };
}

export async function getSystemConfig() {
  await assertAdmin();

  const configMap = { ...(await getSystemConfigMap()) };

  // The effective installation language: a missing or unsupported value reads as English.
  configMap[INSTALLATION_LOCALE_KEY] = await getInstallationLocale();

  // Ensure default for open_registration
  if (!configMap.hasOwnProperty("open_registration")) {
    configMap["open_registration"] = process.env.OPEN_REGISTRATION ?? "false";
  }

  // Guest messaging channel toggles
  if (!configMap.hasOwnProperty("email_enabled")) {
    configMap["email_enabled"] = "true";
  }
  if (!configMap.hasOwnProperty("sms_enabled")) {
    const hasTwilio = !!(configMap["twilio_account_sid"] || process.env.TWILIO_ACCOUNT_SID);
    configMap["sms_enabled"] =
      hasTwilio || configMap.apprise_sms_url || process.env.APPRISE_SMS_URL ? "true" : "false";
  }

  // Ensure defaults for email server configuration
  if (!configMap.hasOwnProperty("email_provider")) {
    let defaultProvider = "console";
    if (process.env.EMAIL_PROVIDER === "apprise") defaultProvider = "apprise";
    else if (process.env.CLOUDFLARE_WORKER_EMAIL_URL) {
      defaultProvider = "cloudflare";
    } else if (process.env.SMTP_HOST) {
      defaultProvider = "smtp";
    }
    configMap["email_provider"] = defaultProvider;
  }

  if (!configMap.hasOwnProperty("email_from")) {
    configMap["email_from"] = process.env.EMAIL_FROM ?? "RSVP to Me <noreply@example.com>";
  }

  if (!configMap.hasOwnProperty("smtp_host")) {
    configMap["smtp_host"] = process.env.SMTP_HOST ?? "";
  }

  if (!configMap.hasOwnProperty("smtp_port")) {
    configMap["smtp_port"] = process.env.SMTP_PORT ?? "587";
  }

  if (!configMap.hasOwnProperty("smtp_secure")) {
    configMap["smtp_secure"] = process.env.SMTP_SECURE ?? "false";
  }

  if (!configMap.hasOwnProperty("smtp_user")) {
    configMap["smtp_user"] = process.env.SMTP_USER ?? "";
  }

  if (!configMap.hasOwnProperty("smtp_pass")) {
    configMap["smtp_pass"] = process.env.SMTP_PASS ?? "";
  }

  if (!configMap.hasOwnProperty("cloudflare_worker_email_url")) {
    configMap["cloudflare_worker_email_url"] = process.env.CLOUDFLARE_WORKER_EMAIL_URL ?? "";
  }

  if (!configMap.hasOwnProperty("cloudflare_worker_api_secret")) {
    configMap["cloudflare_worker_api_secret"] = process.env.CLOUDFLARE_WORKER_API_SECRET ?? "";
  }

  if (!configMap.hasOwnProperty("cloudflare_inbound_forward_to")) {
    configMap["cloudflare_inbound_forward_to"] = process.env.INBOUND_FORWARD_TO ?? "";
  }

  if (!configMap.hasOwnProperty("cloudflare_account_id")) {
    configMap["cloudflare_account_id"] = process.env.CLOUDFLARE_ACCOUNT_ID ?? "";
  }

  if (!configMap.hasOwnProperty("cloudflare_api_token")) {
    configMap["cloudflare_api_token"] = process.env.CLOUDFLARE_API_TOKEN ?? "";
  }

  // Twilio SMS Config
  if (!configMap.hasOwnProperty("twilio_account_sid")) {
    configMap["twilio_account_sid"] = process.env.TWILIO_ACCOUNT_SID ?? "";
  }

  if (!configMap.hasOwnProperty("twilio_auth_token")) {
    configMap["twilio_auth_token"] = process.env.TWILIO_AUTH_TOKEN ?? "";
  }

  if (!configMap.hasOwnProperty("twilio_phone_number")) {
    configMap["twilio_phone_number"] = process.env.TWILIO_PHONE_NUMBER ?? "";
  }

  // Apprise Sidecar & Telegram Bot Config
  if (!configMap.hasOwnProperty("apprise_api_url")) {
    configMap["apprise_api_url"] = process.env.APPRISE_API_URL ?? "";
  }
  if (!configMap.hasOwnProperty("apprise_api_auth")) {
    configMap["apprise_api_auth"] = process.env.APPRISE_API_AUTH ?? "";
  }
  if (!configMap.hasOwnProperty("telegram_bot_token")) {
    configMap["telegram_bot_token"] = "";
  }
  if (!configMap.hasOwnProperty("telegram_bot_id")) {
    configMap["telegram_bot_id"] = "";
  }
  if (!configMap.hasOwnProperty("telegram_bot_username")) {
    configMap["telegram_bot_username"] = "";
  }
  if (!configMap.hasOwnProperty("telegram_enabled")) {
    configMap["telegram_enabled"] = "true";
  }

  configMap.sms_provider ||=
    configMap.apprise_sms_url || process.env.APPRISE_SMS_URL ? "apprise" : "twilio";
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

  if (
    key === "email_provider" ||
    ["signal_enabled", "telegram_enabled", "sms_enabled"].includes(key)
  ) {
    const { setLoginConfig } = await import("@/lib/login-controls");
    const allowed =
      key === "email_provider"
        ? ["console", "smtp", "cloudflare", "cloudflare_api", "apprise"]
        : ["true", "false"];
    if (!allowed.includes(value)) throw new Error("Invalid setting");
    await setLoginConfig(key, value, [key.split("_")[0]]);
    revalidatePath("/admin");
    return { success: true };
  }
  if (
    key.endsWith("_login") ||
    key.startsWith("push_") ||
    (/^apprise_.*_url$/.test(key) && key !== "apprise_api_url") ||
    key === "sms_provider" ||
    key === "telegram_server"
  )
    throw new Error("Invalid configuration key");
  // Only a registered language may become the installation default.
  if (key === INSTALLATION_LOCALE_KEY && !isLocale(value)) {
    const tr = await getRequestTranslator();
    throw new Error(tr("Ui.Errors.Admin.unsupportedDefaultLanguage"));
  }

  const isSecretKey = (CONFIG_SECRET_KEYS as readonly string[]).includes(key);
  if (isSecretKey && value === "••••••••") {
    return { success: true };
  }

  let finalValue = value;
  if (key === "apprise_api_url") {
    const trimmed = value.trim();
    if (trimmed === "") {
      finalValue = "";
    } else {
      const validated = validateAppriseApiUrl(trimmed);
      if (!validated.ok) {
        throw new Error(
          validated.reason === "insecure_url"
            ? "External Apprise URLs must use https://."
            : "Invalid Apprise API URL."
        );
      }
      finalValue = validated.url;
    }

    const existing = await db.systemConfig.findUnique({ where: { key: "apprise_api_url" } });
    const prevRaw = (existing?.value ?? "").trim();
    const prevValidated = prevRaw ? validateAppriseApiUrl(prevRaw) : null;
    const prevNormalized = prevValidated?.ok ? prevValidated.url : prevRaw;

    if (prevNormalized !== finalValue) {
      await db.$transaction(async (tx) => {
        {
          const { disableApprise } = await import("@/lib/login-controls");
          await disableApprise(tx);
        }
        await Promise.all([
          tx.systemConfig.upsert({
            where: { key },
            update: { value: finalValue },
            create: { key, value: finalValue },
          }),
          tx.systemConfig.deleteMany({
            where: { key: { in: ["apprise_api_auth", "apprise_api_auth_url"] } },
          }),
        ]);
      });
      revalidatePath("/admin");
      return { success: true };
    }
  } else if (key === "apprise_api_auth") {
    if (value === "") {
      await db.$transaction([
        db.systemConfig.deleteMany({
          where: { key: { in: ["apprise_api_auth", "apprise_api_auth_url"] } },
        }),
      ]);
      revalidatePath("/admin");
      return { success: true };
    }
    const encoded = encodeAppriseBasicAuth(value);
    if (!encoded.ok) {
      throw new Error("Apprise Basic Auth must be in username:password format.");
    }
    const existingUrl = await db.systemConfig.findUnique({ where: { key: "apprise_api_url" } });
    const effectiveRawUrl = (existingUrl?.value || process.env.APPRISE_API_URL || "").trim();
    const effectiveUrl = effectiveRawUrl ? validateAppriseApiUrl(effectiveRawUrl) : null;
    if (!effectiveUrl?.ok) {
      throw new Error("Configure a valid Apprise API URL before saving credentials.");
    }
    const encryptedAuth = encryptConfig(value);
    await db.$transaction([
      db.systemConfig.upsert({
        where: { key: "apprise_api_auth" },
        update: { value: encryptedAuth },
        create: { key: "apprise_api_auth", value: encryptedAuth },
      }),
      db.systemConfig.upsert({
        where: { key: "apprise_api_auth_url" },
        update: { value: effectiveUrl.url },
        create: { key: "apprise_api_auth_url", value: effectiveUrl.url },
      }),
    ]);
    revalidatePath("/admin");
    return { success: true };
  } else if (key === "telegram_bot_token") {
    throw new Error("Use the Telegram gateway settings.");
  } else if (key === "telegram_bot_id" || key === "telegram_bot_username") {
    throw new Error("Telegram bot identity is derived automatically from the bot token.");
  }

  if (isSecretKey) {
    finalValue = encryptConfig(finalValue);
  }

  await db.systemConfig.upsert({
    where: { key },
    update: { value: finalValue },
    create: { key, value: finalValue },
  });

  revalidatePath("/admin");
  return { success: true };
}

export async function testEmailConfigAction(data: {
  provider: string;
  from: string;
  smtpHost?: string;
  smtpPort?: string;
  smtpSecure?: boolean;
  smtpUser?: string;
  smtpPass?: string;
  cfWorkerUrl?: string;
  cfWorkerSecret?: string;
  cfAccountId?: string;
  cfApiToken?: string;
}) {
  const tr = await getRequestTranslator();

  const session = await assertAdmin();
  if (!session.email) {
    throw new Error(tr("Ui.Errors.Admin.adminEmailIsRequiredToSendTestEmail"));
  }

  let finalSmtpPass = data.smtpPass || "";
  if (finalSmtpPass === "••••••••") {
    const existing = await db.systemConfig.findUnique({ where: { key: "smtp_pass" } });
    finalSmtpPass = existing ? decryptConfig(existing.value) : "";
  }

  let finalCfWorkerSecret = data.cfWorkerSecret || "";
  if (finalCfWorkerSecret === "••••••••") {
    const existing = await db.systemConfig.findUnique({
      where: { key: "cloudflare_worker_api_secret" },
    });
    finalCfWorkerSecret = existing ? decryptConfig(existing.value) : "";
  }

  let finalCfApiToken = data.cfApiToken || "";
  if (finalCfApiToken === "••••••••") {
    const existing = await db.systemConfig.findUnique({ where: { key: "cloudflare_api_token" } });
    finalCfApiToken = existing ? decryptConfig(existing.value) : "";
  }

  const { testEmailConfig } = await import("@/lib/email");

  const result = await testEmailConfig(
    session.email,
    {
      provider: data.provider,
      from: (data.from || "").trim(),
      smtp: {
        host: (data.smtpHost || "").trim(),
        port: parseInt((data.smtpPort || "").trim() || "587"),
        secure: !!data.smtpSecure,
        user: (data.smtpUser || "").trim(),
        pass: finalSmtpPass,
      },
      cloudflare: {
        url: (data.cfWorkerUrl || "").trim(),
        secret: finalCfWorkerSecret,
        accountId: (data.cfAccountId || "").trim(),
        apiToken: finalCfApiToken,
      },
    },
    await getRequestLocale()
  );

  return result;
}

export async function getEmailDiagnosticsAction() {
  await assertAdmin();
  const { recentEmailDiagnostics } = await import("@/lib/delivery-diagnostics");
  return recentEmailDiagnostics();
}

export async function getDeliveryDiagnosticsAction(channel?: DeliveryDiagnosticChannel) {
  await assertAdmin();
  const { deliveryChannelSchema, recentDeliveryDiagnostics } =
    await import("@/lib/delivery-diagnostics");
  const parsed = deliveryChannelSchema.optional().parse(channel);
  return recentDeliveryDiagnostics(parsed);
}

export async function saveAppriseConfigAction(data: { url: string; auth: string }) {
  await assertAdmin();
  const trimmedUrl = data.url.trim();
  let finalUrl = "";
  if (trimmedUrl !== "") {
    const validated = validateAppriseApiUrl(trimmedUrl);
    if (!validated.ok) {
      return {
        success: false as const,
        error:
          validated.reason === "insecure_url"
            ? "External Apprise URLs must use https://."
            : "Invalid Apprise API URL.",
      };
    }
    finalUrl = validated.url;
  }

  const [existing, existingAuth] = await Promise.all([
    db.systemConfig.findUnique({ where: { key: "apprise_api_url" } }),
    db.systemConfig.findUnique({ where: { key: "apprise_api_auth" } }),
  ]);
  const prevRaw = (existing?.value ?? "").trim();
  const prevValidated = prevRaw ? validateAppriseApiUrl(prevRaw) : null;
  const prevNormalized = prevValidated?.ok ? prevValidated.url : prevRaw;
  const urlChanged = prevNormalized !== finalUrl;

  const envRawUrl = (process.env.APPRISE_API_URL || "").trim();
  const envValidated = envRawUrl ? validateAppriseApiUrl(envRawUrl) : null;
  const envAuthDropped =
    !existingAuth?.value &&
    !!process.env.APPRISE_API_AUTH &&
    (!envValidated?.ok || envValidated.url !== finalUrl);

  const keepExistingAuth = data.auth === "••••••••";
  let credentialsCleared = false;

  if (finalUrl === "" || data.auth === "" || (urlChanged && keepExistingAuth)) {
    credentialsCleared = urlChanged && (!!existingAuth?.value || envAuthDropped);
    await db.$transaction(async (tx) => {
      if (urlChanged) {
        const { disableApprise } = await import("@/lib/login-controls");
        await disableApprise(tx);
      }
      await Promise.all([
        tx.systemConfig.upsert({
          where: { key: "apprise_api_url" },
          update: { value: finalUrl },
          create: { key: "apprise_api_url", value: finalUrl },
        }),
        tx.systemConfig.deleteMany({
          where: { key: { in: ["apprise_api_auth", "apprise_api_auth_url"] } },
        }),
      ]);
    });
    revalidatePath("/admin");
    return {
      success: true as const,
      url: finalUrl,
      credentialsCleared,
      hasAuth: false,
    };
  }

  if (!keepExistingAuth) {
    const encoded = encodeAppriseBasicAuth(data.auth);
    if (!encoded.ok) {
      return {
        success: false as const,
        error: "Apprise Basic Auth must be in username:password format.",
      };
    }
    const effectiveRawUrl = finalUrl || (process.env.APPRISE_API_URL || "").trim();
    const effectiveUrl = effectiveRawUrl ? validateAppriseApiUrl(effectiveRawUrl) : null;
    if (!effectiveUrl?.ok) {
      return {
        success: false as const,
        error: "Configure a valid Apprise API URL before saving credentials.",
      };
    }
    const encryptedAuth = encryptConfig(data.auth);
    await db.$transaction(async (tx) => {
      if (urlChanged) {
        const { disableApprise } = await import("@/lib/login-controls");
        await disableApprise(tx);
      }
      await Promise.all([
        tx.systemConfig.upsert({
          where: { key: "apprise_api_url" },
          update: { value: finalUrl },
          create: { key: "apprise_api_url", value: finalUrl },
        }),
        tx.systemConfig.upsert({
          where: { key: "apprise_api_auth" },
          update: { value: encryptedAuth },
          create: { key: "apprise_api_auth", value: encryptedAuth },
        }),
        tx.systemConfig.upsert({
          where: { key: "apprise_api_auth_url" },
          update: { value: effectiveUrl.url },
          create: { key: "apprise_api_auth_url", value: effectiveUrl.url },
        }),
      ]);
    });
    revalidatePath("/admin");
    return {
      success: true as const,
      url: finalUrl,
      credentialsCleared: false,
      hasAuth: true,
    };
  }

  revalidatePath("/admin");
  return {
    success: true as const,
    url: finalUrl,
    credentialsCleared: false,
    hasAuth: true,
  };
}

export async function checkAppriseHealthAction() {
  const session = await assertAdmin();
  const { rateLimit } = await import("@/lib/rateLimit");
  const limit = await rateLimit(`admin-apprise-health:${session.userId}`, 10, 60);
  if (!limit.success) {
    return { ok: false as const, error: "rate_limited" as const };
  }
  const { resolveAppriseConfig } = await import("@/lib/apprise/config");
  const { checkAppriseStatus, checkAppriseDetails } = await import("@/lib/apprise/client");
  const config = await resolveAppriseConfig();
  const statusResult = await checkAppriseStatus(config);
  if (!statusResult.ok) {
    return statusResult;
  }
  const detailsResult = await checkAppriseDetails(config);
  if (!detailsResult.ok) {
    return detailsResult;
  }
  return {
    ok: true as const,
    version: detailsResult.version,
    schemaCount: detailsResult.schemaCount,
  };
}

export async function saveTelegramBotAction(token: string, options?: { confirmReplace?: boolean }) {
  await assertAdmin();
  if (token === "••••••••") {
    return { success: true as const, status: "unchanged" as const };
  }
  const { saveTelegramBotToken, TelegramBotSaveError } = await import("@/lib/apprise/telegram");
  try {
    const result = await saveTelegramBotToken(token, {
      requireConfirmOnReplace: !options?.confirmReplace,
    });
    revalidatePath("/admin");
    return { success: true as const, ...result };
  } catch (err) {
    if (err instanceof TelegramBotSaveError) {
      return {
        success: false as const,
        errorCode: err.code,
        ...(err.currentBotId ? { currentBotId: err.currentBotId } : {}),
        ...(err.currentBotUsername !== undefined
          ? { currentBotUsername: err.currentBotUsername }
          : {}),
      };
    }
    return {
      success: false as const,
      errorCode: "save_failed" as const,
    };
  }
}

export async function testTelegramConfigAction(chatId: string) {
  const session = await assertAdmin();
  const { rateLimit } = await import("@/lib/rateLimit");
  const limit = await rateLimit(`admin-telegram-test:${session.userId}`, 10, 3600);
  if (!limit.success) {
    return { success: false as const, errorCode: "rate_limited" as const };
  }
  const { sendTelegramAdminTest } = await import("@/lib/apprise/telegram");
  return sendTelegramAdminTest(chatId, await getRequestLocale());
}

export async function verifySavedSmtpAction() {
  const session = await assertAdmin();
  const { rateLimit } = await import("@/lib/rateLimit");
  const limit = await rateLimit(`admin-smtp-handshake:${session.userId}`, 5, 60);
  if (!limit.success) return "rate_limited" as const;
  const { verifySavedSmtp } = await import("@/lib/email");
  return verifySavedSmtp();
}

// ── Email templates (copy + toggles, previews, test sends) ───────────────────

function parseTemplateId(
  id: string,
  tr: Awaited<ReturnType<typeof getRequestTranslator>>
): TemplateId {
  if (!TEMPLATE_IDS.includes(id as TemplateId)) {
    throw new Error(tr("Ui.Errors.Admin.unknownEmailTemplate"));
  }
  return id as TemplateId;
}

/**
 * The theme an admin preview or test send uses. `sample` is a base theme id
 * (its defaults) or a theme preset id; undefined means a non-event email,
 * which uses the app-shell theme. An unknown sample falls back to DARK.
 */
async function emailThemeForPreview(sample?: string) {
  const { appShellEmailTheme, resolveEmailTheme } = await import("@/lib/email-theme");
  const { BASE_THEMES } = await import("@/lib/theme");
  if (sample === undefined) return appShellEmailTheme();
  const baseTheme = BASE_THEMES.find((b) => b.id === sample);
  if (baseTheme) {
    return resolveEmailTheme({
      baseTheme: baseTheme.id,
      gradientFrom: baseTheme.defaultGradientFrom,
      gradientTo: baseTheme.defaultGradientTo,
      accentColor: baseTheme.defaultAccent,
    });
  }
  const preset =
    typeof sample === "string" && sample.length <= 64
      ? await db.themePreset.findUnique({
          where: { id: sample },
          select: {
            base: true,
            gradientFrom: true,
            gradientTo: true,
            accentColor: true,
            fontId: true,
          },
        })
      : null;
  if (!preset) return resolveEmailTheme();
  return resolveEmailTheme({
    baseTheme: preset.base,
    gradientFrom: preset.gradientFrom,
    gradientTo: preset.gradientTo,
    accentColor: preset.accentColor,
    fontId: preset.fontId,
  });
}

export async function getEmailTemplatesAdmin() {
  await assertAdmin();
  const { getEmailTemplateSettings } = await import("@/lib/email-settings");
  const localizedMeta = getEmailTemplateMeta(await getRequestTranslator());
  const [templates, samplePresets] = await Promise.all([
    Promise.all(
      TEMPLATE_IDS.map(async (id) => ({
        meta: localizedMeta[id],
        overrides: await getEmailTemplateSettings(id),
      }))
    ),
    // The presets hosts can pick, for the preview's sample-theme list.
    db.themePreset.findMany({
      where: { active: true },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: { id: true, name: true, emoji: true },
    }),
  ]);
  return { templates, samplePresets };
}

export async function saveEmailTemplateAction(id: string, overrides: unknown) {
  const tr = await getRequestTranslator();

  await assertAdmin();
  const templateId = parseTemplateId(id, await getRequestTranslator());
  const { templateOverridesSchema, templateConfigKey } = await import("@/lib/email-settings");
  const parsed = templateOverridesSchema.safeParse(overrides);
  if (!parsed.success) {
    return { success: false as const, error: tr("Ui.Errors.Admin.invalidTemplateSettings") };
  }
  // Persist only real overrides; empty strings mean "use the default".
  const cleaned = Object.fromEntries(
    Object.entries(parsed.data).filter(([, v]) => v !== undefined && v !== "")
  );
  const key = templateConfigKey(templateId);
  if (Object.keys(cleaned).length === 0) {
    await db.systemConfig.deleteMany({ where: { key } });
  } else {
    const value = JSON.stringify(cleaned);
    await db.systemConfig.upsert({ where: { key }, update: { value }, create: { key, value } });
  }
  revalidatePath("/admin");
  return { success: true as const };
}

export async function resetEmailTemplateAction(id: string) {
  await assertAdmin();
  const templateId = parseTemplateId(id, await getRequestTranslator());
  const { templateConfigKey } = await import("@/lib/email-settings");
  await db.systemConfig.deleteMany({ where: { key: templateConfigKey(templateId) } });
  revalidatePath("/admin");
  return { success: true as const };
}

/** Clear every email-template override at once, restoring all shipped defaults. */
export async function resetAllEmailTemplatesAction() {
  await assertAdmin();
  const { count } = await db.systemConfig.deleteMany({
    where: { key: { startsWith: "email_template_" } },
  });
  revalidatePath("/admin");
  return { success: true as const, cleared: count };
}

/** Live preview for the admin editor — renders unsaved state with sample data. */
export async function previewEmailTemplateAction(
  id: string,
  overrides: unknown,
  sampleTheme?: string
) {
  await assertAdmin();
  const templateId = parseTemplateId(id, await getRequestTranslator());
  const { templateOverridesSchema } = await import("@/lib/email-settings");
  const parsed = templateOverridesSchema.safeParse(overrides ?? {});
  const { buildSampleEmail } = await import("@/emails/registry");
  const { renderEmail } = await import("@/emails/render");
  const meta = EMAIL_TEMPLATE_META[templateId];
  const theme = meta.eventScoped
    ? await emailThemeForPreview(sampleTheme ?? "DARK")
    : await emailThemeForPreview();
  const { subject, element } = await buildSampleEmail(
    templateId,
    theme,
    parsed.success ? parsed.data : {},
    await getRequestLocale()
  );
  const { html } = await renderEmail(element);
  return { subject, html };
}

/** Send a sample of any template to the signed-in admin's email. */
export async function sendEmailTemplateTestAction(id: string, sampleTheme?: string) {
  const tr = await getRequestTranslator();

  const session = await assertAdmin();
  if (!session.email) {
    throw new Error(tr("Ui.Errors.Admin.adminEmailIsRequiredToSendATestEmail"));
  }
  const templateId = parseTemplateId(id, await getRequestTranslator());
  const { rateLimit } = await import("@/lib/rateLimit");
  const limit = await rateLimit(`admin-email-test:${session.userId}`, 10, 3600);
  if (!limit.success) {
    return { success: false as const, error: tr("Ui.Errors.Admin.tooManyTestEmailsTryAgainLater") };
  }
  const { getEmailTemplateSettings } = await import("@/lib/email-settings");
  const { buildSampleEmail } = await import("@/emails/registry");
  const { renderEmail } = await import("@/emails/render");
  const { sendRenderedEmail } = await import("@/lib/email");
  const meta = EMAIL_TEMPLATE_META[templateId];
  const theme = meta.eventScoped
    ? await emailThemeForPreview(sampleTheme ?? "DARK")
    : await emailThemeForPreview();
  const overrides = await getEmailTemplateSettings(templateId);
  const { subject, element } = await buildSampleEmail(
    templateId,
    theme,
    overrides,
    await getRequestLocale()
  );
  const { html, text } = await renderEmail(element);
  // Send the real subject (no prefix) so the test matches exactly what a
  // recipient would receive; it goes only to the admin's own inbox.
  await sendRenderedEmail({ to: session.email, subject, html, text }, "admin_test");
  return { success: true as const, sentTo: session.email };
}

export async function testSmsConfigAction(data: {
  sid: string;
  token: string;
  phone: string;
  testTo: string;
}) {
  await assertAdmin();

  let finalToken = data.token || "";
  if (finalToken === "••••••••") {
    const existing = await db.systemConfig.findUnique({ where: { key: "twilio_auth_token" } });
    finalToken = existing ? decryptConfig(existing.value) : "";
  }

  const { testSmsConfig } = await import("@/lib/sms");

  return testSmsConfig(
    data.testTo.trim(),
    {
      sid: (data.sid || "").trim(),
      token: finalToken,
      phone: (data.phone || "").trim(),
    },
    await getRequestLocale()
  );
}

/**
 * Backup Management Actions
 */
export async function createBackupAction() {
  await assertAdmin();
  try {
    const filename = await runBackup();
    revalidatePath("/admin");
    return { success: true as const, filename };
  } catch (err) {
    logBackupFailure("manual", err);
    return { success: false as const };
  }
}

export async function listBackupsAction() {
  await assertAdmin();
  return listBackups();
}

export async function deleteBackupAction(filename: string) {
  await assertAdmin();
  try {
    const success = await deleteBackup(filename);
    revalidatePath("/admin");
    return { success };
  } catch (err) {
    logger.error("admin.backup_delete_failed", safeErrorFields(err));
    return { success: false as const };
  }
}

export async function getBackupConfig() {
  await assertAdmin();

  const configs = await db.systemConfig.findMany({
    where: {
      key: {
        in: ["backup_schedule", "backup_keep_count", "last_backup_time"],
      },
    },
  });

  const configMap: Record<string, string> = {};
  for (const c of configs) {
    configMap[c.key] = c.value;
  }

  return {
    backup_schedule: configMap["backup_schedule"] ?? process.env.BACKUP_SCHEDULE ?? "disabled",
    backup_keep_count:
      parseInt(configMap["backup_keep_count"] ?? "", 10) || (await getBackupKeepCount()),
    last_backup_time: configMap["last_backup_time"] ?? "",
  };
}

export async function updateBackupConfigAction(schedule: string, keepCount: number) {
  const tr = await getRequestTranslator();

  await assertAdmin();

  if (keepCount <= 0) {
    throw new Error(tr("Ui.Errors.Admin.backupRetentionCountMustBeAtLeast1"));
  }

  await db.$transaction([
    db.systemConfig.upsert({
      where: { key: "backup_schedule" },
      update: { value: schedule },
      create: { key: "backup_schedule", value: schedule },
    }),
    db.systemConfig.upsert({
      where: { key: "backup_keep_count" },
      update: { value: keepCount.toString() },
      create: { key: "backup_keep_count", value: keepCount.toString() },
    }),
  ]);

  revalidatePath("/admin");
  return { success: true };
}

// ── Theme Presets (admin CRUD) ────────────────────────────────────────────────

/** Category, tile icon and default mixture must be well formed and in the local catalog. */
async function validatePresentation(value: unknown, message: string) {
  if (value === undefined) return;
  if (
    !validPresetPresentation(value) ||
    !(await areLibraryIconIdsKnown([value.tileIconId, ...(value.effect?.effectIconIds ?? [])]))
  )
    throw new Error(message);
}

export async function getThemePresets() {
  return db.themePreset.findMany({ orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] });
}

export async function createThemePreset(data: {
  name: string;
  emoji: string;
  base: "DARK" | "SOFT" | "BOLD";
  gradientFrom: string;
  gradientTo: string;
  accentColor: string;
  seasonal: boolean;
  month?: number | null;
  cardOpacity?: number | null;
  fontId?: string | null;
  presentation?: import("@/app/generated/prisma/client").Prisma.InputJsonValue;
}) {
  const tr = await getRequestTranslator();

  await assertAdmin();
  if (!isValidFontId(data.fontId)) throw new Error(tr("Ui.Errors.Admin.unknownFont"));
  await validatePresentation(data.presentation, tr("Ui.Errors.Admin.invalidPresetPresentation"));
  const maxOrder = await db.themePreset.aggregate({ _max: { sortOrder: true } });
  const snapshot = {
    name: data.name,
    emoji: data.emoji,
    base: data.base,
    gradientFrom: data.gradientFrom,
    gradientTo: data.gradientTo,
    accentColor: data.accentColor,
    seasonal: data.seasonal,
    month: data.month ?? null,
    cardOpacity: data.cardOpacity ?? null,
    fontId: data.fontId ?? null,
    presentation: data.presentation ?? null,
  };
  const preset = await db.themePreset.create({
    data: {
      ...data,
      active: true,
      sortOrder: (maxOrder._max.sortOrder ?? -1) + 1,
      originalSnapshot: snapshot,
      defaultSnapshot: snapshot,
    },
  });
  revalidatePath("/admin");
  return preset;
}

export async function saveThemePresetDefault(id: string) {
  await assertAdmin();
  const preset = await db.themePreset.findUniqueOrThrow({ where: { id } });
  const snapshot = {
    name: preset.name,
    emoji: preset.emoji,
    base: preset.base,
    gradientFrom: preset.gradientFrom,
    gradientTo: preset.gradientTo,
    accentColor: preset.accentColor,
    seasonal: preset.seasonal,
    month: preset.month ?? null,
    cardOpacity: preset.cardOpacity ?? null,
    fontId: preset.fontId ?? null,
    presentation: preset.presentation,
  };
  await db.themePreset.update({ where: { id }, data: { defaultSnapshot: snapshot } });
  revalidatePath("/admin");
}

export async function updateThemePreset(
  id: string,
  data: Partial<{
    name: string;
    emoji: string;
    base: "DARK" | "SOFT" | "BOLD";
    gradientFrom: string;
    gradientTo: string;
    accentColor: string;
    seasonal: boolean;
    active: boolean;
    sortOrder: number;
    month: number | null;
    cardOpacity: number | null;
    fontId: string | null;
    presentation: import("@/app/generated/prisma/client").Prisma.InputJsonValue;
  }>
) {
  const tr = await getRequestTranslator();

  await assertAdmin();
  if ("fontId" in data && !isValidFontId(data.fontId))
    throw new Error(tr("Ui.Errors.Admin.unknownFont"));
  await validatePresentation(data.presentation, tr("Ui.Errors.Admin.invalidPresetPresentation"));
  await db.themePreset.update({ where: { id }, data });
  revalidatePath("/admin");
  return { success: true };
}

export async function deleteThemePreset(id: string) {
  await assertAdmin();
  await db.themePreset.delete({ where: { id } });
  revalidatePath("/admin");
  return { success: true };
}

export async function createAdminUser(data: {
  name?: string;
  email: string;
  phone?: string;
  role: "GUEST" | "HOST" | "ADMIN";
}): Promise<{ success: true } | { success: false; error: string }> {
  const tr = await getRequestTranslator();

  await assertAdmin();

  const email = data.email.trim().toLowerCase();
  if (!email) {
    return { success: false, error: tr("Ui.Errors.Admin.emailIsRequired") };
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { success: false, error: tr("Ui.Errors.Admin.pleaseEnterAValidEmailAddress") };
  }

  const rawPhone = data.phone?.trim() || undefined;
  const phone = rawPhone ? normalizePhone(rawPhone) : undefined;
  const name = data.name?.trim() || undefined;
  const role = data.role;

  if (!["GUEST", "HOST", "ADMIN"].includes(role)) {
    return { success: false, error: tr("Ui.Errors.Admin.invalidRole") };
  }

  const existingEmail = await db.user.findUnique({ where: { email } });
  if (existingEmail) {
    return { success: false, error: tr("Ui.Errors.Admin.aUserWithThisEmailAlreadyExists") };
  }

  if (phone) {
    const existingPhone = await db.user.findUnique({ where: { phone } });
    if (existingPhone) {
      return { success: false, error: tr("Ui.Errors.Admin.aUserWithThisPhoneNumberAlreadyExists") };
    }
  }

  const newUser = await db.user.create({
    data: { name, email, phone, role },
  });

  const token = randomBytes(32).toString("hex");
  const hashedToken = hashToken(token);
  await db.welcomeReference.create({
    data: {
      userId: newUser.id,
      hash: hashedToken,
      expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000),
    },
  });

  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
  const magicLink = `${appUrl}/auth/sign-in?welcome=${token}`;

  try {
    // A new account has no saved language yet.
    await sendWelcomeEmail(email, magicLink, await getInstallationLocale());
  } catch (err) {
    logger.error("admin.welcome_failed", deliveryErrorFields(err));
  }

  revalidatePath("/admin");
  return { success: true };
}

export async function cancelAccountDeletion(userId: string) {
  await assertAdmin();
  await cancelUserDeletion(userId);
  revalidatePath("/admin");
  return { success: true };
}

export async function deleteUserAccountImmediately(userId: string) {
  const tr = await getRequestTranslator();

  const session = await assertAdmin();
  if (userId === session.userId) {
    throw new Error(tr("Ui.Errors.Admin.youCannotDeleteYourOwnAdminAccount"));
  }
  if (userId === "system") {
    throw new Error(tr("Ui.Errors.Admin.youCannotDeleteTheSystemUser"));
  }

  await performImmediateUserDeletion(userId);

  revalidatePath("/admin");
  return { success: true };
}

/** Labels for the admin preset editor: a tile icon plus up to three mixture icons. */
export async function getPresetIconSummaries(ids: string[]) {
  const tr = await getRequestTranslator();
  await assertAdmin();
  // Server-action input is untrusted at runtime, whatever its declared type.
  if (!Array.isArray(ids) || ids.length > 4 || !ids.every(isLibraryIconIdShape))
    throw new Error(tr("Ui.Errors.Admin.invalidPresetIcons"));
  return getLibraryIconSummaries(ids);
}
