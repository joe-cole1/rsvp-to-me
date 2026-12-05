import { cache } from "react";
import { db } from "@/lib/db";
import { logger, safeErrorFields } from "@/lib/logger";
import {
  DEFAULT_LOCALE,
  INSTALLATION_LOCALE_KEY,
  isLocale,
  resolveLocale,
  type Locale,
} from "./config";

/**
 * The language for visitors and recipients with no saved or browser choice.
 * A missing, unsupported or unreadable value falls back to English, so a
 * language lookup never blocks a page or a notification.
 */
export const getInstallationLocale = cache(async (): Promise<Locale> => {
  try {
    const row = await db.systemConfig.findUnique({
      where: { key: INSTALLATION_LOCALE_KEY },
      select: { value: true },
    });
    return resolveLocale(row?.value);
  } catch (error) {
    // Using English. The raw error can hold personal data (#981).
    logger.warn("i18n.locale_fallback", { source: "installation", ...safeErrorFields(error) });
    return DEFAULT_LOCALE;
  }
});

/** Store a validated installation language. Callers authorize first. */
export async function saveInstallationLocale(
  locale: unknown,
  client: Pick<typeof db, "systemConfig"> = db
): Promise<Locale | null> {
  if (!isLocale(locale)) return null;
  await client.systemConfig.upsert({
    where: { key: INSTALLATION_LOCALE_KEY },
    update: { value: locale },
    create: { key: INSTALLATION_LOCALE_KEY, value: locale },
  });
  return locale;
}
