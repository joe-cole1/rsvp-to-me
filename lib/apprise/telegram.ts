import "server-only";
import type { Locale } from "@/i18n/config";
import { getTranslator } from "@/i18n/server";
import * as configModule from "@/lib/config";
import { configDigest, decryptConfigStrict, encryptConfig } from "@/lib/crypto";
import { startDeliveryDiagnostic } from "@/lib/delivery-diagnostics";
import { db } from "@/lib/db";
import { logger, safeErrorFields } from "@/lib/logger";
import { createTransportContext } from "@/lib/notifications/transport";
import type { TransportContext } from "@/lib/notifications/types";
import {
  buildTelegramGatewayUrl,
  TELEGRAM_BOT_TOKEN_PATTERN,
  TELEGRAM_PRIVATE_CHAT_ID_PATTERN,
} from "./builders";
import { sendAppriseNotification } from "./client";
import { resolveAppriseConfig, validateAppriseApiUrl } from "./config";

export const TELEGRAM_API_BASE_URL = "https://api.telegram.org";
const TELEGRAM_MAX_RESPONSE_BYTES = 64 * 1024;
const TELEGRAM_BOT_ID_PATTERN = /^[1-9]\d{0,19}$/;

export type ResolvedTelegramBotConfig =
  | { status: "unconfigured" }
  | { status: "disabled"; botId?: string; botUsername?: string }
  | { status: "invalid"; reason: "invalid_token" | "missing_bot_identity" }
  | { status: "configured"; botToken: string; botId: string; botUsername: string };

export type TelegramBotIdentityResult =
  | { ok: true; botId: string; botUsername: string }
  | { ok: false; error: "invalid_token" | "auth_rejected" | "invalid_response" | "unreachable" };

export type TelegramPrivateChatCheckResult =
  | { ok: true; chatId: string }
  | {
      ok: false;
      reason: "not_private" | "chat_not_started" | "auth_rejected" | "unreachable";
    };

export type TelegramBotSaveErrorCode =
  "invalid_token" | "auth_rejected" | "unreachable" | "replace_confirmation_required";

export class TelegramBotSaveError extends Error {
  readonly code: TelegramBotSaveErrorCode;
  readonly currentBotId?: string;
  readonly currentBotUsername?: string | null;

  constructor(
    code: TelegramBotSaveErrorCode,
    message: string,
    extra?: { currentBotId?: string; currentBotUsername?: string | null }
  ) {
    super(message);
    this.name = "TelegramBotSaveError";
    this.code = code;
    this.currentBotId = extra?.currentBotId;
    this.currentBotUsername = extra?.currentBotUsername;
  }
}

export type SaveTelegramBotResult =
  | {
      status: "cleared";
      botId: null;
      botUsername: null;
      revokedConnections: number;
      revokedBindings: number;
    }
  | {
      status: "configured" | "rotated" | "replaced";
      botId: string;
      botUsername: string;
      revokedConnections: number;
      revokedBindings: number;
    };

export type TelegramTestResult =
  | { success: true }
  | {
      success: false;
      errorCode:
        | "apprise_unconfigured"
        | "bot_unconfigured"
        | "invalid_chat_id"
        | "not_private"
        | "chat_not_started"
        | "auth_rejected"
        | "unreachable"
        | "send_failed";
    };

async function readBoundedTelegramJson(
  response: Response
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false }> {
  const rawLength = response.headers.get("content-length");
  if (rawLength !== null) {
    const parsedLength = Number(rawLength);
    if (Number.isFinite(parsedLength) && parsedLength > TELEGRAM_MAX_RESPONSE_BYTES) {
      await response.body?.cancel().catch(() => {});
      return { ok: false };
    }
  }

  let text = "";
  if (!response.body) {
    try {
      text = await response.text();
    } catch {
      return { ok: false };
    }
    if (Buffer.byteLength(text, "utf8") > TELEGRAM_MAX_RESPONSE_BYTES) {
      return { ok: false };
    }
  } else {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > TELEGRAM_MAX_RESPONSE_BYTES) {
          await reader.cancel().catch(() => {});
          return { ok: false };
        }
        chunks.push(value);
      }
      text = Buffer.concat(chunks, total).toString("utf8");
    } catch {
      await reader.cancel().catch(() => {});
      return { ok: false };
    }
  }

  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch {
    return { ok: false };
  }
}

export function resolveTelegramBotCredentials(
  map: Record<string, string>,
  respectEnabledToggle: boolean
): ResolvedTelegramBotConfig {
  const storedToken = (map.telegram_bot_token || "").trim();
  const botId = (map.telegram_bot_id || "").trim();
  const botUsername = (map.telegram_bot_username || "").trim();

  if (!storedToken) {
    return { status: "unconfigured" };
  }
  if (respectEnabledToggle && map.telegram_enabled === "false") {
    return {
      status: "disabled",
      ...(botId ? { botId } : {}),
      ...(botUsername ? { botUsername } : {}),
    };
  }

  let botToken: string;
  try {
    botToken = decryptConfigStrict(storedToken).trim();
  } catch (error) {
    logger.warn("apprise.telegram.invalid_token", safeErrorFields(error));
    return { status: "invalid", reason: "invalid_token" };
  }

  if (!TELEGRAM_BOT_TOKEN_PATTERN.test(botToken)) {
    return { status: "invalid", reason: "invalid_token" };
  }

  const activeServer = validateAppriseApiUrl(
    map.apprise_api_url?.trim() || process.env.APPRISE_API_URL || ""
  );
  const bound = validateAppriseApiUrl(map.telegram_server || "");
  if (activeServer.ok && (!bound.ok || bound.url !== activeServer.url))
    return { status: "invalid", reason: "invalid_token" };
  const tokenPrefix = botToken.split(":")[0];
  if (!TELEGRAM_BOT_ID_PATTERN.test(botId) || botId !== tokenPrefix || !botUsername) {
    return { status: "invalid", reason: "missing_bot_identity" };
  }

  return { status: "configured", botToken, botId, botUsername };
}

function isMissingMockExport(err: unknown, exportName: string): boolean {
  return err instanceof Error && err.message.includes(`No "${exportName}" export`);
}

async function safeGetSystemConfigMap(
  configMap?: Record<string, string>
): Promise<Record<string, string>> {
  if (configMap) return configMap;
  try {
    return await configModule.getSystemConfigMap();
  } catch (err) {
    // Allow partial unit/integration test mocks of `@/lib/config` that only stub `getChannelConfig`.
    if (isMissingMockExport(err, "getSystemConfigMap")) {
      return {};
    }
    throw err;
  }
}

async function safeGetFreshSystemConfigMap(
  configMap?: Record<string, string>
): Promise<Record<string, string>> {
  if (configMap) return configMap;
  try {
    return await configModule.getFreshSystemConfigMap();
  } catch (err) {
    if (isMissingMockExport(err, "getFreshSystemConfigMap")) {
      return safeGetSystemConfigMap();
    }
    throw err;
  }
}

/**
 * Resolve Telegram bot token and immutable bot identity from `SystemConfig`.
 * Fails closed when credentials are corrupt or bot identity does not match.
 */
export async function resolveTelegramBotConfig(
  configMap?: Record<string, string>
): Promise<ResolvedTelegramBotConfig> {
  const map = await safeGetSystemConfigMap(configMap);
  return resolveTelegramBotCredentials(map, true);
}

/** Uncached Telegram bot config lookup for post-queue / post-IO authorization rechecks. */
export async function resolveFreshTelegramBotConfig(
  configMap?: Record<string, string>
): Promise<ResolvedTelegramBotConfig> {
  const map = await safeGetFreshSystemConfigMap(configMap);
  return resolveTelegramBotCredentials(map, true);
}

/** Uncached combined Apprise + Telegram config read for per-attempt dispatch. */
export async function resolveFreshTelegramAndAppriseConfig(configMap?: Record<string, string>) {
  const map = await safeGetFreshSystemConfigMap(configMap);
  const [appriseConfig, telegramConfig] = await Promise.all([
    resolveAppriseConfig(map),
    Promise.resolve(resolveTelegramBotCredentials(map, true)),
  ]);
  return { appriseConfig, telegramConfig };
}

export async function getActiveTelegramBotId(
  configMap?: Record<string, string>
): Promise<string | null> {
  const resolved = await resolveTelegramBotConfig(configMap);
  return resolved.status === "configured" ? resolved.botId : null;
}

export async function getActiveTelegramBotUsername(
  configMap?: Record<string, string>
): Promise<string | null> {
  const resolved = await resolveTelegramBotConfig(configMap);
  return resolved.status === "configured" ? resolved.botUsername : null;
}

export async function isTelegramOffered(): Promise<boolean> {
  const map = await safeGetSystemConfigMap();
  const [apprise, bot] = await Promise.all([
    resolveAppriseConfig(map),
    resolveTelegramBotConfig(map),
  ]);
  return apprise.status === "configured" && bot.status === "configured";
}

/**
 * Validate a Telegram bot token via `getMe` and extract its immutable numeric `botId`
 * and `username`. Never logs the token or URL.
 */
export async function fetchTelegramBotIdentity(
  botToken: string,
  options?: { context?: TransportContext; apiBaseUrl?: string }
): Promise<TelegramBotIdentityResult> {
  const trimmed = botToken.trim();
  if (!TELEGRAM_BOT_TOKEN_PATTERN.test(trimmed)) {
    return { ok: false, error: "invalid_token" };
  }

  const baseUrl = (options?.apiBaseUrl ?? TELEGRAM_API_BASE_URL).replace(/\/+$/, "");
  const transport = options?.context ?? createTransportContext();

  return transport.run<TelegramBotIdentityResult>(
    async (signal) => {
      const response = await fetch(`${baseUrl}/bot${trimmed}/getMe`, {
        method: "GET",
        redirect: "error",
        signal,
        headers: { Accept: "application/json" },
      });

      if (response.status === 401 || response.status === 403 || response.status === 404) {
        await response.body?.cancel().catch(() => {});
        return { ok: false, error: "auth_rejected" };
      }

      if (response.status < 200 || response.status >= 300) {
        await response.body?.cancel().catch(() => {});
        return { ok: false, error: "unreachable" };
      }

      const json = await readBoundedTelegramJson(response);
      if (!json.ok || json.data.ok !== true) {
        return { ok: false, error: "invalid_response" };
      }

      const result = json.data.result;
      if (!result || typeof result !== "object" || Array.isArray(result)) {
        return { ok: false, error: "invalid_response" };
      }
      const record = result as Record<string, unknown>;
      const id = record.id;
      const username =
        typeof record.username === "string" ? record.username.trim().replace(/^@/, "") : "";
      if (
        record.is_bot !== true ||
        typeof id !== "number" ||
        !Number.isSafeInteger(id) ||
        id <= 0 ||
        !username
      ) {
        return { ok: false, error: "invalid_response" };
      }

      const botId = String(id);
      if (!TELEGRAM_BOT_ID_PATTERN.test(botId) || botId !== trimmed.split(":")[0]) {
        return { ok: false, error: "invalid_response" };
      }

      return { ok: true, botId, botUsername: username };
    },
    () => ({ ok: false, error: "unreachable" })
  );
}

/**
 * Verify via Telegram `getChat` using an existing `AbortSignal` that `chatId` is a
 * positive private user chat (`chat.type === "private"`) that has started the bot.
 */
export async function verifyTelegramPrivateChatWithSignal(
  botToken: string,
  chatId: string,
  signal: AbortSignal,
  apiBaseUrl = TELEGRAM_API_BASE_URL
): Promise<TelegramPrivateChatCheckResult> {
  const trimmedToken = botToken.trim();
  if (!TELEGRAM_BOT_TOKEN_PATTERN.test(trimmedToken)) {
    return { ok: false, reason: "auth_rejected" };
  }

  const trimmedChatId = chatId.trim();
  if (!TELEGRAM_PRIVATE_CHAT_ID_PATTERN.test(trimmedChatId)) {
    return { ok: false, reason: "not_private" };
  }

  const baseUrl = apiBaseUrl.replace(/\/+$/, "");
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/bot${trimmedToken}/getChat`, {
      method: "POST",
      redirect: "error",
      signal,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ chat_id: trimmedChatId }),
    });
  } catch {
    return { ok: false, reason: "unreachable" };
  }

  if (response.status === 401 || response.status === 404) {
    await response.body?.cancel().catch(() => {});
    return { ok: false, reason: "auth_rejected" };
  }

  if (response.status === 400 || response.status === 403) {
    const json = await readBoundedTelegramJson(response);
    if (json.ok && (json.data.error_code === 401 || json.data.error_code === 404)) {
      return { ok: false, reason: "auth_rejected" };
    }
    return { ok: false, reason: "chat_not_started" };
  }

  if (response.status < 200 || response.status >= 300) {
    await response.body?.cancel().catch(() => {});
    return { ok: false, reason: "unreachable" };
  }

  const json = await readBoundedTelegramJson(response);
  if (!json.ok) {
    return { ok: false, reason: "unreachable" };
  }

  if (json.data.ok !== true) {
    const errorCode = json.data.error_code;
    if (errorCode === 401 || errorCode === 404) {
      return { ok: false, reason: "auth_rejected" };
    }
    if (errorCode === 400 || errorCode === 403) {
      return { ok: false, reason: "chat_not_started" };
    }
    return { ok: false, reason: "unreachable" };
  }

  const result = json.data.result;
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return { ok: false, reason: "unreachable" };
  }
  const record = result as Record<string, unknown>;
  if (record.type !== "private" || String(record.id) !== trimmedChatId) {
    return { ok: false, reason: "not_private" };
  }

  return { ok: true, chatId: trimmedChatId };
}

export async function verifyTelegramPrivateChat(
  botToken: string,
  chatId: string,
  options?: { context?: TransportContext; apiBaseUrl?: string }
): Promise<TelegramPrivateChatCheckResult> {
  const trimmedToken = botToken.trim();
  if (!TELEGRAM_BOT_TOKEN_PATTERN.test(trimmedToken)) {
    return { ok: false, reason: "auth_rejected" };
  }
  const trimmedChatId = chatId.trim();
  if (!TELEGRAM_PRIVATE_CHAT_ID_PATTERN.test(trimmedChatId)) {
    return { ok: false, reason: "not_private" };
  }

  const transport = options?.context ?? createTransportContext();
  return transport.run<TelegramPrivateChatCheckResult>(
    (signal) =>
      verifyTelegramPrivateChatWithSignal(trimmedToken, trimmedChatId, signal, options?.apiBaseUrl),
    () => ({ ok: false, reason: "unreachable" })
  );
}

// The administrator confirms this particular change to this bot. A second
// administrator may have replaced it while the confirmation was on screen.
export async function previewBotChange(
  token: string,
  sessionId: string,
  tx: import("../login-methods").Tx = db
) {
  const { config } = await import("../login-methods");
  const { lockoutCount } = await import("../login-controls");
  const map = await config(tx);
  const blocked = await lockoutCount(["telegram", "oidc:telegram"], tx);
  return {
    blocked,
    revision: configDigest(
      "telegram-change",
      sessionId,
      token.trim(),
      String(blocked),
      JSON.stringify(
        Object.keys(map)
          .sort()
          .map((k) => [k, map[k]])
      )
    ),
  };
}

async function enforceBotChange(
  tx: import("../login-methods").Tx,
  token: string,
  revision: string | undefined,
  admin?: { userId: string; sessionId: string }
) {
  if (admin)
    await tx.session.findFirstOrThrow({
      where: {
        id: admin.sessionId,
        userId: admin.userId,
        expiresAt: { gt: new Date() },
        user: { role: "ADMIN", deletedAt: null, deletionScheduledAt: null },
      },
      select: { id: true },
    });
  if (revision === undefined) return; // Internal writers perform their own lockout check.
  const current = await previewBotChange(token, admin?.sessionId ?? "", tx);
  if (current.blocked || current.revision !== revision)
    throw new Error("Telegram settings changed");
}

/**
 * Save, rotate, replace, or clear the Telegram bot token.
 * - Same `botId` rotation preserves active Telegram enrollments and bindings.
 * - Different `botId` replacement transactionally revokes prior enrollments and
 *   bindings (incrementing `generation`) and expires open Telegram challenges.
 */
export async function saveTelegramBotToken(
  rawToken: string,
  options?: {
    context?: TransportContext;
    apiBaseUrl?: string;
    admin?: { userId: string; sessionId: string };
    requireConfirmOnReplace?: boolean;
    revision?: string;
  }
): Promise<SaveTelegramBotResult> {
  const trimmed = rawToken.trim();

  if (trimmed === "") {
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('telegram:bot-config', 0))`;
      const { disable } = await import("../login-controls");
      await enforceBotChange(tx, trimmed, options?.revision, options?.admin);
      await disable(tx, ["telegram", "oidc:telegram"], true);
      await tx.systemConfig.deleteMany({
        where: {
          key: {
            in: [
              "telegram_bot_token",
              "telegram_bot_id",
              "telegram_bot_username",
              "telegram_server",
              "oidc_telegram_enabled",
              "oidc_telegram_client_id",
              "oidc_telegram_secret",
              "oidc_telegram_generation",
            ],
          },
        },
      });
      await tx.notificationChallenge.updateMany({
        where: { channel: "telegram", usedAt: null },
        data: { usedAt: new Date() },
      });
    });
    return {
      status: "cleared",
      botId: null,
      botUsername: null,
      revokedConnections: 0,
      revokedBindings: 0,
    };
  }

  if (!TELEGRAM_BOT_TOKEN_PATTERN.test(trimmed)) {
    throw new TelegramBotSaveError("invalid_token", "Invalid Telegram bot token format.");
  }

  const identity = await fetchTelegramBotIdentity(trimmed, options);
  if (!identity.ok) {
    if (identity.error === "invalid_token") {
      throw new TelegramBotSaveError("invalid_token", "Invalid Telegram bot token format.");
    }
    if (identity.error === "auth_rejected") {
      throw new TelegramBotSaveError("auth_rejected", "Telegram rejected the bot token.");
    }
    throw new TelegramBotSaveError("unreachable", "Could not verify the Telegram bot token.");
  }

  const encryptedToken = encryptConfig(trimmed);

  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('telegram:bot-config', 0))`;
    const existingRows = await tx.systemConfig.findMany({
      where: { key: { in: ["telegram_bot_id", "telegram_bot_username", "apprise_api_url"] } },
    });
    const existingMap = Object.fromEntries(existingRows.map((r) => [r.key, r.value]));
    const existingBotId = existingMap.telegram_bot_id?.trim() || null;
    const existingBotUsername = existingMap.telegram_bot_username?.trim() || null;
    const botChanged = !!existingBotId && existingBotId !== identity.botId;

    if (botChanged && options?.requireConfirmOnReplace) {
      throw new TelegramBotSaveError(
        "replace_confirmation_required",
        "Confirm replacing the existing Telegram bot before saving.",
        { currentBotId: existingBotId, currentBotUsername: existingBotUsername }
      );
    }

    const now = new Date();

    await enforceBotChange(tx, trimmed, options?.revision, options?.admin);
    if (botChanged) {
      const { disable } = await import("../login-controls");
      await disable(tx, ["telegram", "oidc:telegram"], true);
      await tx.systemConfig.deleteMany({
        where: {
          key: {
            in: [
              "oidc_telegram_enabled",
              "oidc_telegram_client_id",
              "oidc_telegram_secret",
              "oidc_telegram_generation",
            ],
          },
        },
      });
    }
    const mismatchWhere = {
      channel: "telegram",
      revokedAt: null,
      OR: [{ botId: null }, { botId: { not: identity.botId } }],
    };

    const revokedConnections = await tx.notificationConnection.updateMany({
      where: mismatchWhere,
      data: { status: "REVOKED", revokedAt: now, generation: { increment: 1 } },
    });
    const revokedBindings = await tx.notificationBinding.updateMany({
      where: mismatchWhere,
      data: { revokedAt: now },
    });

    if (botChanged || revokedConnections.count > 0 || revokedBindings.count > 0) {
      await tx.notificationChallenge.updateMany({
        where: { channel: "telegram", usedAt: null },
        data: { usedAt: now },
      });
    }

    const server = validateAppriseApiUrl(
      existingMap.apprise_api_url?.trim() || process.env.APPRISE_API_URL || ""
    );
    const value = server.ok ? server.url : "";
    await tx.systemConfig.upsert({
      where: { key: "telegram_server" },
      create: { key: "telegram_server", value },
      update: { value },
    });
    await tx.systemConfig.upsert({
      where: { key: "telegram_bot_token" },
      update: { value: encryptedToken },
      create: { key: "telegram_bot_token", value: encryptedToken },
    });
    await tx.systemConfig.upsert({
      where: { key: "telegram_bot_id" },
      update: { value: identity.botId },
      create: { key: "telegram_bot_id", value: identity.botId },
    });
    await tx.systemConfig.upsert({
      where: { key: "telegram_bot_username" },
      update: { value: identity.botUsername },
      create: { key: "telegram_bot_username", value: identity.botUsername },
    });

    return {
      status: !existingBotId ? "configured" : botChanged ? "replaced" : "rotated",
      botId: identity.botId,
      botUsername: identity.botUsername,
      revokedConnections: revokedConnections.count,
      revokedBindings: revokedBindings.count,
    };
  });
}

/**
 * Send an admin diagnostic test message to a verified private Telegram chat via Apprise.
 */
export async function sendTelegramAdminTest(
  rawChatId: string,
  locale: Locale,
  options?: { context?: TransportContext; apiBaseUrl?: string }
): Promise<TelegramTestResult> {
  const chatId = rawChatId.trim();
  if (!TELEGRAM_PRIVATE_CHAT_ID_PATTERN.test(chatId)) {
    return { success: false, errorCode: "invalid_chat_id" };
  }

  const map = await safeGetFreshSystemConfigMap();
  const appriseConfig = await resolveAppriseConfig(map);
  if (appriseConfig.status !== "configured") {
    return { success: false, errorCode: "apprise_unconfigured" };
  }

  const telegramConfig = resolveTelegramBotCredentials(map, false);
  if (telegramConfig.status !== "configured") {
    return { success: false, errorCode: "bot_unconfigured" };
  }

  const chatCheck = await verifyTelegramPrivateChat(telegramConfig.botToken, chatId, options);
  if (!chatCheck.ok) {
    return { success: false, errorCode: chatCheck.reason };
  }

  const urls = buildTelegramGatewayUrl({ botToken: telegramConfig.botToken, chatId });
  const t = await getTranslator(locale);
  const finishDiagnostic = startDeliveryDiagnostic("telegram", "admin_test", "apprise");
  const outcome = await sendAppriseNotification(
    appriseConfig,
    { urls, body: t("Telegram.test"), format: "text" },
    options?.context
  );
  finishDiagnostic([outcome]);

  if (outcome.status === "accepted") {
    return { success: true };
  }
  return { success: false, errorCode: "send_failed" };
}
