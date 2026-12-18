import "server-only";
import { getSystemConfigMap } from "@/lib/config";
import { resolveAppriseConfig } from "@/lib/apprise/config";
import { resolveTelegramBotConfig, type ResolvedTelegramBotConfig } from "@/lib/apprise/telegram";

/**
 * Apprise and Telegram state for one notification batch, resolved from a single
 * `SystemConfig` map. Callers that need an uncached read pass the fresh map in.
 */
export async function resolveNotificationRuntimeConfig(
  options: { configMap?: Record<string, string>; includeTelegramBot?: boolean } = {}
) {
  const map = options.configMap ?? (await getSystemConfigMap());
  const [appriseConfig, telegramConfig] = await Promise.all([
    resolveAppriseConfig(map),
    options.includeTelegramBot
      ? resolveTelegramBotConfig(map)
      : Promise.resolve<ResolvedTelegramBotConfig | null>(null),
  ]);
  return {
    map,
    appriseConfigured: appriseConfig.status === "configured",
    telegramConfig,
    activeTelegramBotId: telegramConfig?.status === "configured" ? telegramConfig.botId : null,
  };
}
