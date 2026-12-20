"use server";

import { revalidatePath } from "next/cache";
import { getRequestLocale, getRequestTranslator } from "@/i18n/server";
import { assertAdmin } from "@/lib/auth-guards";
import { decryptConfigStrict } from "@/lib/crypto";
import { db } from "@/lib/db";
import type { DeliveryDiagnosticChannel } from "@/lib/delivery-diagnostics";
import { hasCompleteSmtpCredentials, resolveSmtpPassword } from "@/lib/delivery-policy.cjs";

async function resolveMaskedSecret(opts: {
  submittedSecret: string;
  submittedDestination: string;
  secretKey: string;
  destinationKey: string;
  envSecret: string | undefined;
  envDestination: string | undefined;
}): Promise<{ value: string; rejected: boolean }> {
  if (opts.submittedSecret !== "••••••••") {
    return { value: opts.submittedSecret, rejected: false };
  }
  const rows = await db.systemConfig.findMany({
    where: { key: { in: [opts.secretKey, opts.destinationKey] } },
    select: { key: true, value: true },
  });
  const rowMap = new Map(rows.map((row) => [row.key, row.value]));
  const hasSecretRow = rowMap.has(opts.secretKey);
  const secretRowValue = rowMap.get(opts.secretKey) ?? "";
  const hasDestRow = rowMap.has(opts.destinationKey);
  const destRowValue = rowMap.get(opts.destinationKey) ?? "";
  const submittedDest = opts.submittedDestination.trim().toLowerCase();

  if (hasSecretRow) {
    if (!secretRowValue) {
      return { value: "", rejected: false };
    }
    const dbDest = hasDestRow ? destRowValue.trim().toLowerCase() : "";
    if (!dbDest || submittedDest !== dbDest) {
      return { value: "", rejected: true };
    }
    try {
      return { value: decryptConfigStrict(secretRowValue), rejected: false };
    } catch {
      return { value: "", rejected: true };
    }
  }

  const envDest = (opts.envDestination || "").trim().toLowerCase();
  if (hasDestRow) {
    const dbDest = destRowValue.trim().toLowerCase();
    if (opts.envSecret && dbDest && envDest && dbDest === envDest && submittedDest === envDest) {
      return { value: opts.envSecret, rejected: false };
    }
    return { value: "", rejected: Boolean(opts.envSecret) };
  }

  if (opts.envSecret && envDest && submittedDest === envDest) {
    return { value: opts.envSecret, rejected: false };
  }
  return { value: "", rejected: Boolean(opts.envSecret) };
}

async function resolveMaskedSmtpSecret(host: string) {
  const rows = await db.systemConfig.findMany({
    where: { key: { in: ["smtp_pass", "smtp_host", "smtp_auth_mode"] } },
    select: { key: true, value: true },
  });
  const map = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  return resolveSmtpPassword(map, host);
}

export async function testEmailConfigAction(data: {
  provider: string;
  from: string;
  smtpHost?: string;
  smtpPort?: string;
  smtpSecure?: boolean;
  smtpAuthMode?: "none" | "credentials";
  smtpUser?: string;
  smtpPass?: string;
  cfAccountId?: string;
  cfApiToken?: string;
}) {
  const tr = await getRequestTranslator();

  const session = await assertAdmin();
  if (!session.email) {
    throw new Error(tr("Ui.Errors.Admin.adminEmailIsRequiredToSendTestEmail"));
  }

  const smtpHost = (data.smtpHost || "").trim();
  const smtpUser = (data.smtpUser || "").trim();
  const rawSmtpPass = data.smtpPass || "";
  const cfAccountId = (data.cfAccountId || "").trim();

  let smtpPass = "";
  let cfApiToken = "";

  if (data.provider === "smtp") {
    if (
      !hasCompleteSmtpCredentials(smtpUser, rawSmtpPass) ||
      (data.smtpAuthMode === "none" && smtpUser) ||
      (data.smtpAuthMode === "credentials" && !smtpUser)
    ) {
      return { success: false, error: tr("Ui.Errors.Admin.smtpCredentialsRequired") };
    }
    if (rawSmtpPass === "••••••••") {
      const resolved = await resolveMaskedSmtpSecret(smtpHost);
      if (!resolved) {
        return {
          success: false,
          error: tr("Ui.Errors.Admin.reenterSmtpPasswordForDifferentHost"),
        };
      }
      smtpPass = resolved;
    } else {
      smtpPass = rawSmtpPass;
    }
  } else if (data.provider === "cloudflare_api") {
    const resolved = await resolveMaskedSecret({
      submittedSecret: data.cfApiToken || "",
      submittedDestination: cfAccountId,
      secretKey: "cloudflare_api_token",
      destinationKey: "cloudflare_account_id",
      envSecret: process.env.CLOUDFLARE_API_TOKEN,
      envDestination: process.env.CLOUDFLARE_ACCOUNT_ID,
    });
    if (resolved.rejected) {
      return {
        success: false,
        error: tr("Ui.Errors.Admin.reenterCloudflareApiTokenForDifferentAccount"),
      };
    }
    cfApiToken = resolved.value;
  }

  const { testEmailConfig } = await import("@/lib/email");

  const result = await testEmailConfig(
    session.email,
    {
      provider: data.provider,
      from: (data.from || "").trim(),
      smtp: {
        host: smtpHost,
        port: parseInt((data.smtpPort || "").trim() || "587", 10),
        secure: !!data.smtpSecure,
        user: smtpUser,
        pass: smtpPass,
      },
      cloudflare: {
        accountId: cfAccountId,
        apiToken: cfApiToken,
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

export async function checkAppriseHealthAction() {
  const session = await assertAdmin();
  const { rateLimit } = await import("@/lib/rateLimit");
  const limit = await rateLimit(`admin-apprise-health:${session.userId}`, 10, 60);
  if (!limit.success) {
    return { ok: false as const, error: "rate_limited" as const };
  }
  const { resolveAppriseConfig } = await import("@/lib/apprise/config");
  const { getAppriseCapabilities, capabilityProjection } =
    await import("@/lib/apprise/capabilities");
  const result = await getAppriseCapabilities(await resolveAppriseConfig(), true);
  if (!result.ok) return result;
  return {
    ok: true as const,
    version: result.version,
    schemaCount: result.schemaCount,
    capabilities: capabilityProjection(result),
  };
}

export async function previewTelegramBotAction(token: string) {
  const admin = await assertAdmin();
  if (!admin.sessionId) throw new Error("Session required");
  const { previewBotChange } = await import("@/lib/apprise/telegram");
  return previewBotChange(token, admin.sessionId);
}
export async function saveTelegramBotAction(token: string, options?: { revision?: string }) {
  const admin = await assertAdmin();
  if (!admin.sessionId) throw new Error("Session required");
  if (token === "••••••••") {
    return { success: true as const, status: "unchanged" as const };
  }
  const { saveTelegramBotToken, TelegramBotSaveError } = await import("@/lib/apprise/telegram");
  try {
    const result = await saveTelegramBotToken(token, {
      admin: { userId: admin.userId, sessionId: admin.sessionId },
      requireConfirmOnReplace: !options?.revision,
      revision: options?.revision ?? (token.trim() ? undefined : ""),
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

export async function appriseAvailabilityAction() {
  await assertAdmin();
  const { resolveAppriseConfig } = await import("@/lib/apprise/config");
  const { getAppriseCapabilities, capabilityProjection } =
    await import("@/lib/apprise/capabilities");
  return capabilityProjection(await getAppriseCapabilities(await resolveAppriseConfig()));
}
