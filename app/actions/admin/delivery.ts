"use server";

import { revalidatePath } from "next/cache";
import { getRequestLocale, getRequestTranslator } from "@/i18n/server";
import { assertAdmin } from "@/lib/auth-guards";
import { decryptConfig } from "@/lib/crypto";
import { db } from "@/lib/db";
import type { DeliveryDiagnosticChannel } from "@/lib/delivery-diagnostics";

export async function testEmailConfigAction(data: {
  provider: string;
  from: string;
  smtpHost?: string;
  smtpPort?: string;
  smtpSecure?: boolean;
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

  let finalSmtpPass = data.smtpPass || "";
  if (finalSmtpPass === "••••••••") {
    const existing = await db.systemConfig.findUnique({ where: { key: "smtp_pass" } });
    finalSmtpPass = existing ? decryptConfig(existing.value) : "";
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
        port: parseInt((data.smtpPort || "").trim() || "587", 10),
        secure: !!data.smtpSecure,
        user: (data.smtpUser || "").trim(),
        pass: finalSmtpPass,
      },
      cloudflare: {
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
