import { cookies } from "next/headers";
import { LOCALE_COOKIE } from "@/i18n/config";
import { adoptLoginLocale, writeLocaleCookie } from "@/i18n/preferences";
import { consumeLoginToken } from "@/lib/auth";
import { writeSessionCookie } from "@/lib/session";

export async function verifyMagicToken(token: string) {
  const result = await consumeLoginToken(token);
  if (!result) return false;
  await writeSessionCookie(result.session);
  const locale = await adoptLoginLocale(result.user, (await cookies()).get(LOCALE_COOKIE)?.value);
  if (locale) await writeLocaleCookie(locale);
  return true;
}
