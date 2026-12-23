"use server";

import { hashToken } from "@/lib/hash";
import { db } from "@/lib/db";
import { cookies } from "next/headers";
import { isLocale, resolveLocale, LOCALE_COOKIE, type Locale } from "@/i18n/config";
import { getInstallationLocale } from "@/i18n/installation";
import { getRequestTranslator } from "@/i18n/server";
import {
  requestLogin,
  registerHost,
  defaultSource,
  isOpenRegistrationActive,
  verifySignInCode,
  type LoginOptions,
} from "@/lib/auth";
import { enqueueProof } from "@/lib/login-delivery";
import { normalizeSource, budget, digest } from "@/lib/login-methods";
import { hasCountryCode } from "@/lib/phone";
import { RegisterHostSchema } from "@/lib/schemas";
import { authRateKey } from "@/lib/auth-rate-key";
import { rateLimit } from "@/lib/rateLimit";
import { getClientIp, isTrustedIpConfigured } from "@/lib/clientIp";
import { assertCaptcha } from "@/lib/captcha";
import { hasRealAdmin, matchesInitialAdminEmail } from "@/lib/admin-promotion";
import { checkEmailService } from "@/lib/email";
import { logger } from "@/lib/logger";

/**
 * A sign-in message uses the recipient's saved language. Without one, it uses
 * the requesting browser's choice (never saved here), then the site default.
 *
 * Any saved value, even one this build no longer supports, skips the browser on
 * purpose: the request comes from whoever typed the address, so its browser may
 * not be the account owner's. The site default stands in instead (#962 review,
 * 6985fd04).
 */
async function signInMessageLocale(saved: string | null | undefined): Promise<Locale> {
  const fallback = await getInstallationLocale();
  if (saved != null) return resolveLocale(saved, fallback);
  return resolveLocale((await cookies()).get(LOCALE_COOKIE)?.value, fallback);
}

async function registrationRateLimited(email: string): Promise<boolean> {
  const keys = [authRateKey("id", "register", email)];
  if (isTrustedIpConfigured()) keys.unshift(authRateKey("ip", "register", await getClientIp()));
  for (const key of keys) {
    if (!(await rateLimit(key, 3, 3600)).success) return true;
  }
  return false;
}

/**
 * Whether a setup message could be sent at all. Asked before the address is
 * looked at, so every address gets the same answer. Checks have their own
 * budget: correcting a wrong SMTP password must not use up the setup attempts.
 */
async function setupEmailProblem(email: string): Promise<string | null> {
  const t = await getRequestTranslator();
  const keys = [authRateKey("id", "setup-check", email)];
  if (isTrustedIpConfigured()) keys.unshift(authRateKey("ip", "setup-check", await getClientIp()));
  for (const key of keys) {
    const limit = await rateLimit(key, 10, 600);
    if (!limit.success)
      return t("Ui.Login.limit", {
        minutes: Math.max(1, Math.ceil((limit.reset.getTime() - Date.now()) / 60000)),
      });
  }
  const state = await checkEmailService();
  if (state === "ready") return null;
  logger.error("auth.setup_email_unavailable", { reason: state });
  return t("Ui.Auth.setupDeliveryFailed");
}

export async function startAdminSetupAction(
  rawEmail: string,
  rawName: string,
  captchaToken?: string | null,
  rawSiteLocale?: unknown
): Promise<ResponseData> {
  const t = await getRequestTranslator();
  const parsed = RegisterHostSchema.safeParse({ email: rawEmail, name: rawName, inviteCode: "" });
  if (!parsed.success || (rawSiteLocale !== undefined && !isLocale(rawSiteLocale))) {
    return { success: false, error: t("Ui.Errors.Auth.invalidRegistration") };
  }
  const { email, name } = parsed.data;
  await assertCaptcha("register", captchaToken);
  // Once an administrator exists, setup is closed and always answers the same way.
  const open = !(await hasRealAdmin());
  if (open) {
    const problem = await setupEmailProblem(email);
    if (problem) return { success: false, error: problem };
  }
  if (await registrationRateLimited(email)) {
    return { success: false, error: t("Ui.Errors.Auth.registrationLimit") };
  }

  const started = Date.now();
  const allowed = open && matchesInitialAdminEmail(email);
  if (allowed)
    await db.user.upsert({ where: { email }, create: { email, role: "GUEST" }, update: {} });
  const result = await requestLogin(
    email,
    "/admin",
    allowed
      ? JSON.stringify({
          registrationName: name,
          initialAdminSetup: true,
          siteLocale: rawSiteLocale,
        })
      : undefined,
    allowed ? {} : { decoy: true }
  );
  return respond(result.id, result.challenge, started);
}

type ResponseData = { success: boolean; error?: string; flowId?: string };
async function respond(
  flowId: string,
  challenge: Awaited<ReturnType<typeof requestLogin>>["challenge"],
  started: number
) {
  // Resolve request cookies before after(). Use the same response path for decoys.
  const recipient = await db.user.findUnique({
    where: { id: challenge?.record.userId ?? "system" },
    select: { preferredLocale: true },
  });
  const locale = await signInMessageLocale(recipient?.preferredLocale);
  if (challenge) enqueueProof(challenge, locale);
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, 350 - (Date.now() - started))));
  return { success: true, flowId };
}
export async function sendMagicLinkAction(
  rawIdentifier: string,
  redirect?: string,
  captchaToken?: string | null,
  options: LoginOptions = {}
): Promise<ResponseData> {
  const started = Date.now(),
    t = await getRequestTranslator();
  const source = options.source ?? defaultSource(rawIdentifier);
  const identifier = normalizeSource(source, rawIdentifier);
  if (!identifier) return { success: false, error: t("Ui.Errors.Auth.invalidIdentifier") };
  // Checks the format only, before any lookup, so it says nothing about accounts.
  if (source === "sms" && !hasCountryCode(identifier))
    return { success: false, error: t("Ui.Common.phoneCountryCode") };
  await assertCaptcha("signin", captchaToken);
  const keys = [authRateKey("id", "magic-link", budget(source, identifier))];
  if (isTrustedIpConfigured()) keys.unshift(authRateKey("ip", "magic-link", await getClientIp()));
  for (const key of keys) {
    const limit = await rateLimit(key, key.startsWith("ip:") ? 20 : 5, 600);
    if (!limit.success)
      return {
        success: false,
        error: t("Ui.Login.limit", {
          minutes: Math.max(1, Math.ceil((limit.reset.getTime() - Date.now()) / 60000)),
        }),
      };
  }
  if (source === "email" && redirect?.startsWith("/auth/accept-cohost?token=")) {
    const token = new URLSearchParams(redirect.split("?")[1]).get("token");
    if (
      token &&
      token.length <= 128 &&
      (await db.coHostInvitation.findFirst({
        where: { email: identifier, token: hashToken(token), expiresAt: { gt: new Date() } },
      }))
    )
      await db.user.upsert({
        where: { email: identifier },
        create: { email: identifier, role: "GUEST" },
        update: {},
      });
  }
  const result = await requestLogin(identifier, redirect, undefined, { ...options, source });
  return respond(result.id, result.challenge, started);
}
export async function registerHostAction(
  rawEmail: string,
  rawName: string,
  rawInviteCode: string,
  captchaToken?: string | null,
  source = "email"
): Promise<ResponseData> {
  const started = Date.now(),
    t = await getRequestTranslator();
  const parsed = RegisterHostSchema.pick({ name: true, inviteCode: true }).safeParse({
    name: rawName,
    inviteCode: rawInviteCode,
  });
  const value = normalizeSource(source, rawEmail);
  if (!value || !parsed.success)
    return { success: false, error: t("Ui.Errors.Auth.invalidRegistration") };
  if (source === "sms" && !hasCountryCode(value))
    return { success: false, error: t("Ui.Common.phoneCountryCode") };
  await assertCaptcha("register", captchaToken);
  if (await registrationRateLimited(source === "email" ? value : budget(source, value)))
    return { success: false, error: t("Ui.Errors.Auth.registrationLimit") };
  if (!(await isOpenRegistrationActive()) && !parsed.data.inviteCode)
    return { success: false, error: t("Ui.Errors.Auth.inviteRequired") };
  const result = await registerHost(value, parsed.data.name, parsed.data.inviteCode ?? "", source);
  if (!result.success || !result.flowId) return { success: false, error: result.error };
  return respond(result.flowId, result.challenge ?? null, started);
}
export async function verifySignInCodeAction(
  identifier: string,
  code: string,
  flowId?: string
): Promise<{ success: true } | { success: false; error: string }> {
  const t = await getRequestTranslator();
  const failure = { success: false as const, error: t("Ui.Errors.Auth.invalidCode") };
  if (
    typeof identifier !== "string" ||
    identifier.length > 150 ||
    !/^\d{6}$/.test(code) ||
    !flowId ||
    !/^[a-f0-9]{48}$/.test(flowId)
  )
    return failure;
  // Reject a missing HMAC key before performing any database lookup.
  digest("verify", flowId);
  const flow = await db.authFlow.findUnique({ where: { id: flowId } });
  const value = flow && normalizeSource(flow.source, identifier);
  if (!flow || !value || digest(flow.source, value) !== flow.identifierHash) return failure;
  const keys = [authRateKey("id", "signin-code", budget(flow.source, value))];
  if (isTrustedIpConfigured()) keys.unshift(authRateKey("ip", "signin-code", await getClientIp()));
  for (const key of keys) {
    const limit = await rateLimit(key, key.startsWith("ip:") ? 20 : 10, 600);
    if (!limit.success)
      return {
        success: false,
        error: t("Ui.Login.limit", {
          minutes: Math.max(1, Math.ceil((limit.reset.getTime() - Date.now()) / 60000)),
        }),
      };
  }
  // Both decoy and real flows must wait through the same verification floor.
  const started = Date.now();
  const verified = await verifySignInCode(value, code, flowId);
  if (!verified)
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, 350 - (Date.now() - started))));
  return verified ? { success: true } : failure;
}
