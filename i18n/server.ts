import { cache } from "react";
import { cookies } from "next/headers";
import { createTranslator } from "next-intl";
import { getSessionUser } from "@/lib/session-user";
import { isLocale, LOCALE_COOKIE, type Locale } from "./config";
import { loadMessages } from "./catalogs";
import { getInstallationLocale } from "./installation";
import { getRequestEventLocale } from "./event-locale";
/** The requesting browser's explicit, supported language choice, if any. */
export async function getBrowserLocale(): Promise<Locale | null> {
  const value = (await cookies()).get(LOCALE_COOKIE)?.value;
  return isLocale(value) ? value : null;
}
/** The visitor's own choice: their account language, then their browser's. */
const getChosenLocale = cache(async (): Promise<Locale | null> => {
  const user = await getSessionUser();
  if (isLocale(user?.preferredLocale)) return user.preferredLocale;
  return getBrowserLocale();
});
/**
 * The site-wide language for shared chrome (the root layout and header), which
 * a client-side navigation away from an event keeps: the visitor's choice,
 * then the installation default (English if unset). It ignores the event.
 */
export const getSiteRequestLocale = cache(
  async (): Promise<Locale> => (await getChosenLocale()) ?? (await getInstallationLocale())
);
/**
 * The language for this request's content: the visitor's choice, then the
 * language of the event page requested, then the installation default.
 */
export const getRequestLocale = cache(
  async (): Promise<Locale> =>
    (await getChosenLocale()) ?? (await getRequestEventLocale()) ?? (await getInstallationLocale())
);
export async function getTranslator(locale: Locale) {
  return createTranslator({ locale, messages: await loadMessages(locale) });
}
export async function getRequestTranslator() {
  return getTranslator(await getRequestLocale());
}
