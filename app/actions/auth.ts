"use server";

import { db } from "@/lib/db";
import { cookies } from "next/headers";
import { isLocale, resolveLocale, LOCALE_COOKIE, type Locale } from "@/i18n/config";
import { getInstallationLocale } from "@/i18n/installation";
import { getRequestTranslator } from "@/i18n/server";
import {
  createLoginChallenge,
  registerHost,
  isOpenRegistrationActive,
  looksLikePhone,
  normalizeLoginIdentifier,
  loginIdentifierWhere,
  verifySignInCode,
} from "@/lib/auth";
import { sendMagicLinkEmail } from "@/lib/email";
import { sendMagicLinkSms } from "@/lib/sms";
import { SendMagicLinkSchema, RegisterHostSchema, VerifySignInCodeSchema } from "@/lib/schemas";
import { authRateKey } from "@/lib/auth-rate-key";
import { logger } from "@/lib/logger";
import { deliveryErrorFields } from "@/lib/delivery-error";
import { rateLimit } from "@/lib/rateLimit";
import { getClientIp, isTrustedIpConfigured } from "@/lib/clientIp";
import { assertCaptcha } from "@/lib/captcha";
import { hasRealAdmin, matchesInitialAdminEmail } from "@/lib/admin-promotion";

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

export async function startAdminSetupAction(
  rawEmail: string,
  rawName: string,
  captchaToken?: string | null,
  rawSiteLocale?: unknown
): Promise<{ success: boolean; error?: string }> {
  const t = await getRequestTranslator();
  const parsed = RegisterHostSchema.safeParse({ email: rawEmail, name: rawName, inviteCode: "" });
  if (!parsed.success || (rawSiteLocale !== undefined && !isLocale(rawSiteLocale))) {
    return { success: false, error: t("Ui.Errors.Auth.invalidRegistration") };
  }
  const { email, name } = parsed.data;
  await assertCaptcha("register", captchaToken);
  if (await registrationRateLimited(email)) {
    return { success: false, error: t("Ui.Errors.Auth.registrationLimit") };
  }
  // Same response for ineligible emails/accounts; never reveal the configured address.
  if (!matchesInitialAdminEmail(email) || (await hasRealAdmin())) return { success: true };
  await db.user.upsert({ where: { email }, create: { email, role: "GUEST" }, update: {} });
  const challenge = await createLoginChallenge(
    email,
    "/admin",
    // The site language rides with the setup intent and is applied only after proof.
    JSON.stringify({
      registrationName: name,
      initialAdminSetup: true,
      ...(rawSiteLocale !== undefined ? { siteLocale: rawSiteLocale } : {}),
    })
  );
  if (!challenge) return { success: true };
  const recipient = await db.user.findUnique({
    where: { email },
    select: { preferredLocale: true },
  });
  const locale = await signInMessageLocale(recipient?.preferredLocale);
  try {
    await sendMagicLinkEmail(email, challenge.link, locale, challenge.code);
  } catch (error) {
    logger.error("auth.delivery_failed", { channel: "email", ...deliveryErrorFields(error) });
    return { success: false, error: t("Ui.Auth.setupDeliveryFailed") };
  }
  return { success: true };
}

export async function sendMagicLinkAction(
  rawIdentifier: string,
  redirect?: string,
  captchaToken?: string | null
): Promise<{ success: boolean; error?: string }> {
  const t = await getRequestTranslator();
  // Validate input
  const parseResult = SendMagicLinkSchema.safeParse({ identifier: rawIdentifier });
  if (!parseResult.success) {
    return { success: false, error: t("Ui.Errors.Auth.invalidIdentifier") };
  }
  const identifier = normalizeLoginIdentifier(parseResult.data.identifier);
  await assertCaptcha("signin", captchaToken);

  // SEC-45: only apply the per-IP limiter when a trusted proxy IP is configured.
  // Without one, getClientIp() collapses to loopback and this becomes a single
  // shared bucket across ALL clients — 20 sign-in attempts anywhere would lock
  // every user out. The per-identifier limiter below is the real protection in
  // that mode (as documented in lib/clientIp.ts); a proxy deployment sets
  // TRUSTED_IP_HEADER to restore per-client granularity.
  if (isTrustedIpConfigured()) {
    const ip = await getClientIp();
    const ipLimit = await rateLimit(authRateKey("ip", "magic-link", ip), 20, 600);
    if (!ipLimit.success) {
      return {
        success: false,
        error: t("Ui.Errors.Auth.ipLimit"),
      };
    }
  }

  // Rate limit by identifier: max 5 per 10 minutes
  const idLimit = await rateLimit(authRateKey("id", "magic-link", identifier), 5, 600);
  if (!idLimit.success) {
    return {
      success: false,
      error: t("Ui.Errors.Auth.identifierLimit"),
    };
  }

  const isPhone = looksLikePhone(identifier);
  const challenge = await createLoginChallenge(identifier, redirect);

  // SEC-40: never reveal whether an account exists. When createLoginChallenge returns
  // null (no user for this identifier) we send nothing but return the SAME
  // success response as a real send — otherwise the sign-in screen renders a
  // distinct "sign-in failed" state for unknown identifiers, letting an attacker
  // enumerate registered emails/phones. This refines SEC-14a, which unified the
  // error CODE but still branched success vs. failure on account existence.
  if (!challenge) {
    return { success: true };
  }

  const recipient = await db.user.findUnique({
    where: loginIdentifierWhere(identifier),
    select: { preferredLocale: true },
  });
  const recipientLocale = await signInMessageLocale(recipient?.preferredLocale);
  try {
    if (isPhone) {
      await sendMagicLinkSms(identifier, challenge.link, recipientLocale, challenge.code);
    } else {
      await sendMagicLinkEmail(identifier, challenge.link, recipientLocale, challenge.code);
    }
  } catch (err) {
    logger.error("auth.delivery_failed", {
      channel: isPhone ? "sms" : "email",
      ...deliveryErrorFields(err),
    });
    return { success: false, error: "auth_failed" };
  }

  return { success: true };
}

export async function registerHostAction(
  rawEmail: string,
  rawName: string,
  rawInviteCode: string,
  captchaToken?: string | null
): Promise<{ success: boolean; error?: string }> {
  const t = await getRequestTranslator();
  // Validate input
  const parseResult = RegisterHostSchema.safeParse({
    email: rawEmail,
    name: rawName,
    inviteCode: rawInviteCode,
  });
  if (!parseResult.success) {
    return { success: false, error: t("Ui.Errors.Auth.invalidRegistration") };
  }

  const { email, name, inviteCode } = parseResult.data;
  await assertCaptcha("register", captchaToken);
  // Keep destination protection even without a trustworthy client IP.
  if (await registrationRateLimited(email)) {
    return { success: false, error: t("Ui.Errors.Auth.registrationLimit") };
  }

  const openReg = await isOpenRegistrationActive();
  if (!openReg && (!inviteCode || inviteCode.trim() === "")) {
    return { success: false, error: t("Ui.Errors.Auth.inviteRequired") };
  }

  const result = await registerHost(email, name, inviteCode ?? "");

  if (result.success) {
    const challenge = result.challenge;
    if (challenge) {
      const recipient = await db.user.findUnique({
        where: loginIdentifierWhere(email),
        select: { preferredLocale: true },
      });
      const locale = await signInMessageLocale(recipient?.preferredLocale);
      await sendMagicLinkEmail(email, challenge.link, locale, challenge.code);
    }
  }

  return { success: result.success, ...(result.error ? { error: result.error } : {}) };
}

// The caller navigates with safeRedirectPath(); echoing a client-supplied
// redirect back from here would only hand it unvalidated input to trust.
export async function verifySignInCodeAction(
  rawIdentifier: string,
  rawCode: string
): Promise<{ success: false; error: string } | { success: true }> {
  const t = await getRequestTranslator();
  // SEC-40: every rejected code challenge has the same public response.
  const failure = { success: false as const, error: t("Ui.Errors.Auth.invalidCode") };
  const parsed = VerifySignInCodeSchema.safeParse({ identifier: rawIdentifier, code: rawCode });
  // Malformed input can never verify, and must not mint arbitrary limiter keys.
  if (!parsed.success) return failure;
  const identifier = normalizeLoginIdentifier(parsed.data.identifier);
  // SEC-45: never turn the loopback fallback into a shared sign-in bucket.
  if (isTrustedIpConfigured()) {
    const ip = await getClientIp();
    if (!(await rateLimit(authRateKey("ip", "signin-code", ip), 20, 600)).success) return failure;
  }
  if (!(await rateLimit(authRateKey("id", "signin-code", identifier), 10, 600)).success)
    return failure;
  if (!(await verifySignInCode(identifier, parsed.data.code))) return failure;
  return { success: true };
}
