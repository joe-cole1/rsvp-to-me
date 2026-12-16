import { getAppOrigin } from "@/lib/event-social";
import { LOCALE_COOKIE } from "@/i18n/config";
import { adoptLoginLocale, localeCookieOptions } from "@/i18n/preferences";
import { type NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { sealSession, COOKIE_NAME, SESSION_TTL } from "@/lib/session";
import { isSafeRedirect, consumeLoginToken } from "@/lib/auth";
import { hashToken } from "@/lib/hash";
import { maskDestination } from "@/lib/notifications/channels";
import { getRequestLocale, getTranslator } from "@/i18n/server";

const headers = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};
const invalid = () =>
  NextResponse.redirect(getAppOrigin() + "/auth/sign-in?error=invalid-token", {
    status: 303,
    headers,
  });
export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token");
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return invalid();
  const row = await db.magicToken.findFirst({
    where: {
      token: hashToken(token),
      type: "LOGIN",
      channel: { in: ["email", "sms"] },
      used: false,
      expiresAt: { gt: new Date() },
    },
  });
  if (!row?.destination || !row.channel || !row.methodId) return invalid();
  const locale = await getRequestLocale();
  const t = await getTranslator(locale);
  const title = t("Ui.Login.confirm", { address: maskDestination(row.channel, row.destination) })
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return new NextResponse(
    `<!doctype html><html lang="${locale}"><head><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1"><title>${title}</title><style>body{font:1rem system-ui;display:grid;min-height:90vh;place-items:center;color-scheme:light dark}main{text-align:center;padding:2rem}h1{font-size:1.4rem;overflow-wrap:anywhere}button{padding:.85rem 1.5rem;font:inherit;cursor:pointer;border-radius:.75rem}</style></head><body><main><h1>${title}</h1><form method=post><button type=submit>${t("Ui.Auth.signIn")}</button></form></main></body></html>`,
    {
      headers: {
        ...headers,
        "Referrer-Policy": "origin",
        "Content-Type": "text/html;charset=utf-8",
      },
    }
  );
}
export async function POST(request: NextRequest) {
  const origin = getAppOrigin();
  if (request.headers.get("origin") !== origin)
    return new NextResponse(null, { status: 403, headers });
  const rawRedirect = request.nextUrl.searchParams.get("redirect");
  const result = await consumeLoginToken(request.nextUrl.searchParams.get("token") ?? "");
  if (!result) return invalid();
  const { user, session } = result;
  const sealed = await sealSession(session);
  // Validate redirect at the point of use — defence in depth against encoded payloads
  // that bypassed the check in createMagicLink (e.g. %2F-encoded slashes).
  const destination =
    rawRedirect && isSafeRedirect(rawRedirect) ? `${origin}${rawRedirect}` : `${origin}/dashboard`;

  const response = NextResponse.redirect(destination, { status: 303, headers });
  response.cookies.set(COOKIE_NAME, sealed, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production" && process.env.DISABLE_HSTS !== "true",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL,
  });

  const locale = await adoptLoginLocale(user, request.cookies.get(LOCALE_COOKIE)?.value);
  if (locale) response.cookies.set(LOCALE_COOKIE, locale, localeCookieOptions);
  return response;
}
