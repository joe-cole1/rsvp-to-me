"use server";

import { cookies } from "next/headers";
import { authRateKey } from "@/lib/auth-rate-key";
import { assertCaptcha } from "@/lib/captcha";
import { getClientIp, isTrustedIpConfigured } from "@/lib/clientIp";
import { db } from "@/lib/db";
import { digest } from "@/lib/login-methods";
import {
  finishCookieDeletion,
  startAuthorization,
  pendingIdentity,
  type OidcStart,
} from "@/lib/oidc";
import { finishAuthorization, formReceipt } from "@/lib/oidc-account";
import { rateLimit } from "@/lib/rateLimit";
import { RegisterHostSchema } from "@/lib/schemas";
import { safeRedirectPath } from "@/lib/safe-redirect";
import { getSession } from "@/lib/session";

type Result = { url: string } | { error: true };
export async function startOidc(input: OidcStart): Promise<Result> {
  try {
    return { url: await startAuthorization(input) };
  } catch {
    // Provider errors can include tokens, identifiers or sensitive URLs.
    return { error: true };
  }
}

export async function finishOidc(
  receipt: string,
  registration?: { name: string; inviteCode: string },
  captcha?: string | null,
  replaceMethodId?: string
): Promise<Result> {
  try {
    const { row, proof } = await pendingIdentity();
    if (
      replaceMethodId !== undefined &&
      (typeof replaceMethodId !== "string" ||
        replaceMethodId.length !== 64 ||
        (!proof.register && registration !== undefined) ||
        row.provider !== "custom")
    )
      return { error: true };
    const input =
      registration === undefined
        ? undefined
        : RegisterHostSchema.pick({ name: true, inviteCode: true }).parse(registration);
    if (input) {
      await assertCaptcha("register", captcha);
      const keys = [
        authRateKey("id", "register", digest("oidc:signup", proof.issuer, proof.subject)),
      ];
      if (isTrustedIpConfigured()) keys.unshift(authRateKey("ip", "register", await getClientIp()));
      for (const key of keys) if (!(await rateLimit(key, 3, 3600)).success) return { error: true };
    }
    const destination = await finishAuthorization(row, proof, receipt, input, replaceMethodId);
    return { url: safeRedirectPath(destination) };
  } catch {
    return { error: true };
  }
}

export async function cancelOidc(receipt: string): Promise<Result> {
  try {
    const { row } = await pendingIdentity();
    const session = await getSession();
    // A stale tab must not cancel a newer proof or a different account's form.
    if (receipt !== formReceipt(row.id, session?.sessionId)) return { error: true };
    const removed = await db.authTransaction.deleteMany({
      where: { id: row.id, browserHash: row.browserHash, purpose: "oidc:finish" },
    });
    if (removed.count !== 1) return { error: true };
    (await cookies()).delete(finishCookieDeletion());
    return { url: session ? "/profile" : "/auth/sign-in" };
  } catch {
    return { error: true };
  }
}
