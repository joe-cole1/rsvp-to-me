import { cache } from "react";
import { cookies } from "next/headers";
import { createTranslator } from "next-intl";
import { getSessionUser } from "@/lib/session-user";
import { isLocale, LOCALE_COOKIE, type Locale } from "./config";
import { loadMessages } from "./catalogs";
import { getInstallationLocale } from "./installation";
/** The requesting browser's explicit, supported language choice, if any. */
export async function getBrowserLocale(): Promise<Locale | null> {
  const value = (await cookies()).get(LOCALE_COOKIE)?.value;
  return isLocale(value) ? value : null;
}
/** Account preference, then browser choice, then the installation default (English if unset). */
export const getRequestLocale = cache(async (): Promise<Locale> => {
  const user = await getSessionUser();
  if (isLocale(user?.preferredLocale)) return user.preferredLocale;
  return (await getBrowserLocale()) ?? (await getInstallationLocale());
});
export async function getTranslator(locale: Locale) {
  return createTranslator({ locale, messages: await loadMessages(locale) });
}
export async function getRequestTranslator() {
  return getTranslator(await getRequestLocale());
}
