"use server";

import { randomBytes } from "node:crypto";
import { cookies, headers } from "next/headers";
import { getRequestLocale, getRequestTranslator } from "@/i18n/server";
import { LOCALE_COOKIE, resolveLocale } from "@/i18n/config";
import { adoptLoginLocale, writeLocaleCookie } from "@/i18n/preferences";
import { getClientIp, isTrustedIpConfigured } from "@/lib/clientIp";
import { enqueue } from "@/lib/login-delivery";
import { digest } from "@/lib/login-methods";
import { getSession, writeSessionCookie } from "@/lib/session";
import { beginPasskey, finishPasskey, passkeyRequest } from "@/lib/passkeys";
import { passkeyOrigin } from "@/lib/passkey-origin";
import { rateLimit } from "@/lib/rateLimit";

async function requestContext(step: "begin" | "finish", userId?: string) {
  const origin = (await headers()).get("origin");
  if (!origin || passkeyOrigin({})?.origin !== origin) return null;
  if (userId) {
    if (!(await rateLimit(digest("passkey", step, "user", userId), 30, 60)).success) return null;
    if (
      isTrustedIpConfigured() &&
      !(await rateLimit(digest("passkey", step, "ip", await getClientIp()), 120, 600)).success
    )
      return null;
  } else {
    // Check per-IP before the shared anonymous quota when TRUSTED_IP_HEADER is
    // configured so one abusive IP cannot exhaust anonymous starts for other visitors (#1030).
    if (
      isTrustedIpConfigured() &&
      !(await rateLimit(digest("passkey", step, "ip", await getClientIp()), 120, 600)).success
    )
      return null;
    // Bound the shared workload even when a caller discards or rotates cookies.
    if (!(await rateLimit(digest("passkey", step, "anonymous"), 300, 60)).success) return null;
  }
  const secure = origin.startsWith("https://");
  const name = secure ? "__Host-rsvp-passkey" : "rsvp-passkey";
  const jar = await cookies();
  let token = jar.get(name)?.value;
  if (!token || !/^[0-9a-f]{64}$/.test(token)) {
    if (step === "finish") return null;
    token = randomBytes(32).toString("hex");
    jar.set(name, token, { path: "/", httpOnly: true, secure, sameSite: "strict" });
  }
  const browserHash = digest("passkey", token);
  if (!(await rateLimit(digest("passkey", step, browserHash), 30, 600)).success) return null;
  return { origin, browserHash };
}

async function currentOwner() {
  const session = await getSession();
  return session?.sessionId ? { userId: session.userId, sessionId: session.sessionId } : null;
}

export async function startPasskeyAction(raw: unknown) {
  try {
    const input = passkeyRequest.parse(raw);
    const session = await currentOwner();
    const context = await requestContext("begin", session?.userId);
    if (!context) return null;
    const owner = input.purpose === "login" ? null : session;
    return await beginPasskey(input, owner, context.browserHash, context.origin);
  } catch {
    return null;
  }
}

export async function finishPasskeyAction(flowId: string, raw: unknown) {
  try {
    if (typeof flowId !== "string" || !/^[0-9a-f]{48}$/.test(flowId)) return false;
    const owner = await currentOwner();
    const context = await requestContext("finish", owner?.userId);
    if (!context) return false;
    const t = await getRequestTranslator();
    const result = await finishPasskey(
      flowId,
      raw,
      owner,
      context.browserHash,
      context.origin,
      t("Ui.Passkey.name")
    );
    if (!result) return false;
    if (result.kind === "check") return true;
    const { session, user } = result.session;
    await writeSessionCookie(session);
    if (result.kind === "enroll") {
      const locale = resolveLocale(user.preferredLocale, await getRequestLocale());
      for (const target of result.notices) enqueue({ userId: user.id, target, locale });
    } else {
      const locale = await adoptLoginLocale(user, (await cookies()).get(LOCALE_COOKIE)?.value);
      if (locale) await writeLocaleCookie(locale);
    }
    return true;
  } catch {
    // Verification errors can contain credential IDs and authenticator data.
    return false;
  }
}
