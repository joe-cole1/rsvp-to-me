import { cache } from "react";
import { db } from "@/lib/db";
import {
  DEFAULT_LOCALE,
  INSTALLATION_LOCALE_KEY,
  isLocale,
  resolveLocale,
  type Locale,
} from "./config";

export { INSTALLATION_LOCALE_KEY };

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
    console.error("[i18n] Could not read the installation language; using English:", error);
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
