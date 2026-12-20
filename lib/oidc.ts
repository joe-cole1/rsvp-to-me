import "server-only";
import * as client from "openid-client";
import { z } from "zod";
import { cookies } from "next/headers";
import { randomBytes } from "node:crypto";
import {
  resolveFreshTelegramAndAppriseConfig,
  verifyTelegramPrivateChat,
} from "./apprise/telegram";
import { TELEGRAM_PRIVATE_CHAT_ID_PATTERN } from "./apprise/builders";
import { getClientIp, isTrustedIpConfigured } from "./clientIp";
import { decryptConfigStrict, encryptConfig } from "./crypto";
import { db } from "./db";
import { config, digest, type Tx } from "./login-methods";
import { requireRecentSession } from "./method-policy";
import {
  discoverProvider,
  appOrigin,
  providerCallbackUrl,
  resolveProvider,
  type ProviderConfig,
} from "./oidc-config";
import { rateLimit, rateLimitPrimaryAndShared } from "./rateLimit";
import { safeRedirectPath } from "./safe-redirect";
import { RegisterHostSchema } from "./schemas";
import { getSession } from "./session";

// Apple stays outside the accepted provider set until S256 enforcement is verified.
export const oidcProvider = z.enum(["google", "telegram", "custom"]);
const purpose = z.enum(["login", "register", "enroll", "check"]);
const start = z.strictObject({
  provider: oidcProvider,
  purpose,
  redirect: z.string().max(2048).optional(),
  methodId: z.string().min(1).max(128).optional(),
  replaceMethodId: z.string().length(64).optional(),
});
export type OidcStart = z.input<typeof start>;
const requestData = z.object({
  verifier: z.string(),
  nonce: z.string(),
  redirect: z.string(),
  methodId: z.string().optional(),
  replaceMethodId: z.string().length(64).optional(),
  purpose,
});
const identity = z.object({
  issuer: z.string(),
  subject: z.string().min(1).max(255),
  email: z.string().nullable(),
  name: z.string(),
  chatId: z.string().nullable(),
  redirect: z.string(),
  register: z.boolean().optional(),
});
export type Identity = z.infer<typeof identity>;
export const oidcLifetime = 600;
function transactionName(name: string) {
  // Only explicit HTTP localhost development can use an unprefixed cookie.
  return appOrigin()?.protocol === "http:" ? name : "__Host-" + name;
}
export function finishCookie() {
  return transactionName("rsvp-oidc-finish");
}
export function finishCookieDeletion() {
  const name = finishCookie();
  return { name, path: "/", secure: name.startsWith("__Host-") };
}
export function transactionCookie(url: string) {
  return {
    path: "/",
    httpOnly: true,
    sameSite: "lax" as const,
    secure: new URL(url).protocol === "https:",
    maxAge: oidcLifetime,
  };
}

function returnPath(purpose: OidcStart["purpose"], redirect?: string) {
  if (purpose === "enroll") return "/profile";
  const path = safeRedirectPath(redirect);
  if (purpose !== "check") return path;
  // Co-host acceptance can require an identity check. Carry only the invitation.
  const url = new URL(path, "https://redirect.invalid");
  const token = url.searchParams.get("token");
  return url.pathname === "/auth/accept-cohost" && token && token.length <= 128
    ? "/auth/accept-cohost?token=" + encodeURIComponent(token)
    : "/profile";
}

export async function startAuthorization(raw: OidcStart) {
  const { provider, purpose, redirect, methodId, replaceMethodId } = start.parse(raw);
  const profile = purpose === "enroll" || purpose === "check";
  const session = await getSession();
  if (
    (profile && !session?.sessionId) ||
    (purpose === "check") !== !!methodId ||
    (replaceMethodId && (purpose !== "enroll" || provider !== "custom"))
  )
    throw new Error("Unexpected session");
  const jar = await cookies();
  const rawPrevious = jar.get(transactionName("rsvp-oidc"))?.value;
  // Validate the browser cookie format before any quota lookup so arbitrary values
  // cannot probe or collide with other rate-limit namespaces (#1030).
  const previous = rawPrevious && /^[0-9a-f]{64}$/.test(rawPrevious) ? rawPrevious : undefined;
  if (session?.sessionId) {
    if (!(await rateLimit(digest("oidc:start:user", session.userId), 20, 600)).success)
      throw new Error("Slow down");
  } else if (isTrustedIpConfigured()) {
    // Check the per-IP limit before the shared anonymous quota so one abusive IP
    // cannot exhaust anonymous OIDC starts for other visitors (#1030).
    if (!(await rateLimit(digest("oidc:start:ip", await getClientIp()), 20, 600)).success)
      throw new Error("Slow down");
    if (!(await rateLimit(digest("oidc:anonymous", provider), 60, 60)).success)
      throw new Error("Slow down");
  } else if (previous) {
    // Without a trusted IP, atomically check/increment the browser bucket and
    // charge the shared anonymous cap so concurrent rejections from one browser
    // never drain shared quota and forged cookies never allocate new rows (#1030).
    if (
      !(
        await rateLimitPrimaryAndShared(
          { key: digest("oidc:start:browser", previous), limit: 20, windowSeconds: 600 },
          { key: digest("oidc:anonymous", provider), limit: 60, windowSeconds: 60 }
        )
      ).success
    )
      throw new Error("Slow down");
  } else if (!(await rateLimit(digest("oidc:anonymous", provider), 60, 60)).success) {
    throw new Error("Slow down");
  }
  if (session?.sessionId && purpose === "enroll") {
    await db.$transaction((tx) => requireRecentSession(tx, session.userId, session.sessionId!));
  }
  const settings = resolveProvider(provider, await config());
  if (!settings) throw new Error("Unavailable provider");
  const oidc = await discoverProvider(settings);
  const callback = providerCallbackUrl(provider);
  const nonce = client.randomNonce(),
    verifier = client.randomPKCECodeVerifier(),
    state = client.randomState();
  const url = client.buildAuthorizationUrl(oidc, {
    redirect_uri: callback,
    scope: settings.scopes,
    response_type: "code",
    state,
    nonce,
    code_challenge: await client.calculatePKCECodeChallenge(verifier),
    code_challenge_method: "S256",
  });
  const browser = previous ?? randomBytes(32).toString("hex");
  await db.authTransaction.create({
    data: {
      id: digest("oidc:state", state),
      purpose: "oidc:authorize",
      provider,
      browserHash: digest("oidc:browser", browser),
      revision: settings.revision,
      sessionId: session?.sessionId,
      userId: session?.userId,
      expiresAt: new Date(Date.now() + oidcLifetime * 1000),
      data: encryptConfig(
        JSON.stringify({
          verifier,
          nonce,
          methodId,
          replaceMethodId,
          purpose,
          redirect: returnPath(purpose, redirect),
        })
      ),
    },
  });
  jar.set(transactionName("rsvp-oidc"), browser, transactionCookie(callback));
  return url.href;
}

export async function currentProvider(
  row: { provider: string | null; revision: string | null },
  tx: Tx = db
) {
  const value = resolveProvider(oidcProvider.parse(row.provider), await config(tx));
  if (!value || value.revision !== row.revision) throw new Error("Stale provider");
  return value;
}

// Only called with the signed ID token returned by the code exchange.
// The profile's numeric Telegram id is distinct from the opaque OIDC sub.
export async function readIdentity(
  settings: ProviderConfig,
  claims: client.IDToken,
  redirect: string,
  register = false
): Promise<Identity> {
  if (
    claims.iss !== settings.issuer ||
    !claims.sub ||
    !Number.isSafeInteger(claims.iat) ||
    claims.iat > Date.now() / 1000 + 60 ||
    claims.exp <= Date.now() / 1000 ||
    (claims.azp !== undefined && claims.azp !== settings.clientId) ||
    (Array.isArray(claims.aud)
      ? !claims.aud.includes(settings.clientId) || (claims.aud.length > 1 && !claims.azp)
      : claims.aud !== settings.clientId)
  )
    throw new Error("Unexpected claims");
  let chatId: string | null = null;
  if (settings.id === "telegram") {
    const id = claims.id;
    if (
      (typeof id !== "string" && !Number.isSafeInteger(id)) ||
      !TELEGRAM_PRIVATE_CHAT_ID_PATTERN.test(String(id))
    )
      throw new Error("Missing private identity");
    const { telegramConfig: bot } = await resolveFreshTelegramAndAppriseConfig();
    if (
      bot.status !== "configured" ||
      bot.botId !== settings.botId ||
      settings.clientId !== bot.botId ||
      !(await verifyTelegramPrivateChat(bot.botToken, String(id))).ok
    )
      throw new Error("Unverified chat");
    chatId = String(id);
  }
  const name = RegisterHostSchema.shape.name.safeParse(claims.name);
  const email = RegisterHostSchema.shape.email.safeParse(claims.email);
  return identity.parse({
    issuer: claims.iss,
    subject: claims.sub,
    email: claims.email_verified === true && email.success ? email.data : null,
    name: name.success ? name.data : "",
    chatId,
    redirect,
    ...(register ? { register: true } : {}),
  });
}

export async function exchangeAuthorization(
  provider: string,
  query: URLSearchParams,
  onBound?: (purpose: OidcStart["purpose"], redirect: string) => void
) {
  const id = oidcProvider.parse(provider);
  const state = query.get("state");
  const browser = (await cookies()).get(transactionName("rsvp-oidc"))?.value;
  if (!browser || !state || state.length > 128 || query.getAll("state").length !== 1)
    throw new Error("Invalid callback");
  const session = await getSession();
  const where = {
    id: digest("oidc:state", state),
    provider: id,
    browserHash: digest("oidc:browser", browser),
    purpose: "oidc:authorize",
    expiresAt: { gt: new Date() },
    userId: session?.userId ?? null,
    sessionId: session?.sessionId ?? null,
  };
  // Reserve the code once before any network I/O. A failed exchange requires
  // a new start. The transaction remains revocable during remote operations.
  const row = await db.authTransaction.findFirstOrThrow({ where });
  const request = requestData.parse(JSON.parse(decryptConfigStrict(row.data)));
  const cancelled = query.has("error") || query.getAll("code").length !== 1 || !query.get("code");
  const claimed = cancelled
    ? await db.authTransaction.deleteMany({ where })
    : await db.authTransaction.updateMany({
        where,
        data: { purpose: "oidc:redeeming", data: "" },
      });
  if (claimed.count !== 1) throw new Error("Already used");
  onBound?.(request.purpose, request.redirect);
  if (cancelled) throw new Error("Authorization cancelled");
  const settings = await currentProvider(row);
  const oidc = await discoverProvider(settings);
  const callback = new URL(providerCallbackUrl(id));
  callback.search = query.toString();
  const tokens = await client.authorizationCodeGrant(oidc, callback, {
    expectedState: state,
    expectedNonce: request.nonce,
    pkceCodeVerifier: request.verifier,
    idTokenExpected: true,
  });
  const claims = tokens.claims();
  if (!claims) throw new Error("Identity required");
  const proof = await readIdentity(
    settings,
    claims,
    request.redirect,
    request.purpose === "register"
  );
  return {
    row,
    proof,
    purpose: request.purpose,
    methodId: request.methodId,
    ...(request.replaceMethodId && { replaceMethodId: request.replaceMethodId }),
  };
}

// A signed-in visitor selecting a new identity at sign-in is switching
// accounts. Only an independent sign-in or a matching owner can offer linking.
export function continuationAction(
  row: { userId: string | null; sessionId: string | null },
  session: { userId: string; sessionId?: string } | null
): "wrong" | "signin" | "register" | "link" {
  if (row.userId) {
    if (!session?.sessionId) return "signin";
    return row.userId === session.userId ? "link" : "wrong";
  }
  if (row.sessionId === (session?.sessionId ?? null)) return "register";
  return session?.sessionId ? "link" : "signin";
}

export async function pendingIdentity() {
  const key = (await cookies()).get(finishCookie())?.value;
  if (!key) throw new Error("No signup");
  const row = await db.authTransaction.findFirstOrThrow({
    where: {
      id: digest("oidc:pending", key),
      browserHash: digest("oidc:finish", key),
      purpose: "oidc:finish",
      expiresAt: { gt: new Date() },
    },
  });
  const proof = identity.parse(JSON.parse(decryptConfigStrict(row.data)));
  return { row, proof };
}
