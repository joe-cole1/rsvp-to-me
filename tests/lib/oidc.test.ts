import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { calculatePKCECodeChallenge, Configuration, type IDToken } from "openid-client";
import { decryptConfigStrict, encryptConfig } from "@/lib/crypto";
import { digest } from "@/lib/login-methods";
import {
  continuationAction,
  currentProvider,
  exchangeAuthorization,
  finishCookie,
  pendingIdentity,
  readIdentity,
  startAuthorization,
  type OidcStart,
} from "@/lib/oidc";

const m = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  set: vi.fn(),
  session: vi.fn(),
  limit: vi.fn(),
  primaryAndShared: vi.fn(),
  trusted: vi.fn(),
  recent: vi.fn(),
  resolve: vi.fn(),
  discover: vi.fn(),
  grant: vi.fn(),
  bot: vi.fn(),
  chat: vi.fn(),
  db: {
    systemConfig: { findMany: vi.fn() },
    authTransaction: {
      create: vi.fn(),
      findFirstOrThrow: vi.fn(),
      deleteMany: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => ({ value: m.jar.get(name) }),
    set: m.set,
  }),
}));
vi.mock("@/lib/db", () => ({
  db: { ...m.db, $transaction: (work: (tx: typeof m.db) => unknown) => work(m.db) },
}));
vi.mock("@/lib/session", () => ({ getSession: m.session }));
vi.mock("@/lib/method-policy", () => ({ requireRecentSession: m.recent }));
vi.mock("@/lib/clientIp", () => ({
  isTrustedIpConfigured: m.trusted,
  getClientIp: async () => "192.0.2.1",
}));
vi.mock("@/lib/rateLimit", () => ({
  rateLimit: m.limit,
  rateLimitPrimaryAndShared: m.primaryAndShared,
}));
vi.mock("@/lib/apprise/telegram", () => ({
  resolveFreshTelegramAndAppriseConfig: m.bot,
  verifyTelegramPrivateChat: m.chat,
}));
vi.mock("@/lib/oidc-config", async (original) => ({
  ...(await original<typeof import("@/lib/oidc-config")>()),
  resolveProvider: m.resolve,
  discoverProvider: m.discover,
}));
vi.mock("openid-client", async (original) => ({
  ...(await original<typeof import("openid-client")>()),
  authorizationCodeGrant: m.grant,
}));

const provider = {
  id: "custom",
  issuer: "https://id.example.org",
  clientId: "events",
  clientSecret: "example",
  scopes: "openid profile",
  revision: "initial",
  label: "Example",
  botId: null,
} as const;
const login = { provider: provider.id, purpose: "login" } as const;
const session = { userId: "owner", sessionId: "session" };
const claims = (): IDToken => ({
  iss: provider.issuer,
  sub: "opaque",
  aud: provider.clientId,
  iat: Math.floor(Date.now() / 1000),
  exp: Math.floor(Date.now() / 1000) + 600,
  email: "User@example.org",
  email_verified: true,
  name: " Sam ",
});
const tx = m.db.authTransaction;
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://events.example.org");
  m.jar.clear();
  m.set.mockImplementation((key: string, value: string) => m.jar.set(key, value));
  m.db.systemConfig.findMany.mockResolvedValue([]);
  m.limit.mockResolvedValue({ success: true });
  m.primaryAndShared.mockResolvedValue({ success: true });
  m.resolve.mockReturnValue(provider);
  m.discover.mockResolvedValue(
    new Configuration(
      {
        issuer: provider.issuer,
        authorization_endpoint: provider.issuer + "/authorize",
      },
      provider.clientId
    )
  );
  tx.deleteMany.mockResolvedValue({ count: 1 });
  tx.updateMany.mockResolvedValue({ count: 1 });
  m.grant.mockResolvedValue({ claims });
});
afterEach(() => vi.unstubAllEnvs());

async function begin(input: OidcStart = login) {
  const url = new URL(await startAuthorization(input));
  const row = tx.create.mock.lastCall![0].data;
  tx.findFirstOrThrow.mockResolvedValue(row);
  const request = JSON.parse(decryptConfigStrict(row.data));
  const state = url.searchParams.get("state")!;
  const query = new URLSearchParams({ state, code: "sample" });
  return { url, row, request, state, query };
}

it("binds state, nonce, PKCE, browser, and canonical callback to the reserved transaction", async () => {
  m.jar.set("rsvp-oidc", "a".repeat(64));
  m.trusted.mockReturnValue(true);
  const { url, row, request, state, query } = await begin({
    ...login,
    redirect: "//elsewhere.example.org",
  });
  expect(m.limit).toHaveBeenNthCalledWith(1, digest("oidc:start:ip", "192.0.2.1"), 20, 600);
  expect(m.limit).toHaveBeenNthCalledWith(2, digest("oidc:anonymous", "custom"), 60, 60);
  const callback = "https://events.example.org/auth/oidc/custom/callback";
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    response_type: "code",
    scope: provider.scopes,
    redirect_uri: callback,
    nonce: request.nonce,
    code_challenge_method: "S256",
    code_challenge: await calculatePKCECodeChallenge(request.verifier),
  });
  const browser = m.jar.get("__Host-rsvp-oidc")!;
  expect(m.set).toHaveBeenCalledWith("__Host-rsvp-oidc", expect.stringMatching(/^[a-f0-9]{64}$/), {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: true,
    maxAge: 600,
  });
  expect(browser).not.toBe("a".repeat(64));
  const binding = {
    id: digest("oidc:state", state),
    browserHash: digest("oidc:browser", browser),
    purpose: "oidc:authorize",
    provider: "custom",
  };
  expect(row).toMatchObject({ ...binding, revision: provider.revision });
  expect(row.data).not.toContain(request.verifier);
  const result = await exchangeAuthorization("custom", query);
  expect(result.proof).toMatchObject({
    subject: "opaque",
    email: "user@example.org",
    name: "Sam",
    redirect: "/dashboard",
  });
  expect(tx.updateMany).toHaveBeenCalledWith({
    where: { ...binding, userId: null, sessionId: null, expiresAt: { gt: expect.any(Date) } },
    data: { purpose: "oidc:redeeming", data: "" },
  });
  expect(tx.updateMany).toHaveBeenCalledBefore(m.grant);
  expect(m.grant).toHaveBeenCalledWith(expect.any(Configuration), expect.any(URL), {
    expectedState: state,
    expectedNonce: request.nonce,
    pkceCodeVerifier: request.verifier,
    idTokenExpected: true,
  });
  expect(m.grant.mock.calls[0][1].href).toBe(callback + "?" + query.toString());
});

it("requires the proper session, method and provider before starting authorization", async () => {
  await expect(startAuthorization({ ...login, purpose: "enroll" })).rejects.toThrow();
  await expect(startAuthorization({ ...login, methodId: "unrelated" })).rejects.toThrow();
  m.session.mockResolvedValue(session);
  await expect(startAuthorization({ ...login, purpose: "check" })).rejects.toThrow();
  await expect(
    startAuthorization({
      ...login,
      provider: "google",
      purpose: "enroll",
      replaceMethodId: "a".repeat(64),
    })
  ).rejects.toThrow();
  m.recent.mockRejectedValueOnce(new Error("expired"));
  await expect(startAuthorization({ ...login, purpose: "enroll" })).rejects.toThrow("expired");
  expect(m.discover).not.toHaveBeenCalled();
  const replaceMethodId = "a".repeat(64);
  const { query, row } = await begin({
    ...login,
    purpose: "enroll",
    replaceMethodId,
    redirect: "/other",
  });
  expect(m.recent).toHaveBeenCalledWith(m.db, session.userId, session.sessionId);
  expect(row).toMatchObject(session);
  expect(await exchangeAuthorization("custom", query)).toMatchObject({
    purpose: "enroll",
    replaceMethodId,
    proof: { redirect: "/profile" },
  });
});

it("allows a co-host check to return only to its invitation and reuses a valid browser binding", async () => {
  m.session.mockResolvedValue(session);
  const input = { ...login, purpose: "check", methodId: "federated" } as const;
  const { request } = await begin({
    ...input,
    redirect: "/auth/accept-cohost?token=invite&other=discard",
  });
  expect(request).toMatchObject({
    methodId: "federated",
    redirect: "/auth/accept-cohost?token=invite",
  });
  const browser = m.jar.get("__Host-rsvp-oidc");
  const second = await begin({ ...input, redirect: "/unrelated" });
  expect(second.request.redirect).toBe("/profile");
  expect(m.jar.get("__Host-rsvp-oidc")).toBe(browser);
});

it("stops before discovery when rate limited or disabled", async () => {
  m.limit.mockResolvedValueOnce({ success: false });
  await expect(startAuthorization(login)).rejects.toThrow();
  m.primaryAndShared.mockClear();
  m.jar.set("__Host-rsvp-oidc", "invalid");
  m.limit.mockResolvedValueOnce({ success: false });
  await expect(startAuthorization(login)).rejects.toThrow();
  expect(m.primaryAndShared).not.toHaveBeenCalled();
  m.jar.set("__Host-rsvp-oidc", "a".repeat(64));
  m.primaryAndShared.mockResolvedValueOnce({ success: false });
  await expect(startAuthorization(login)).rejects.toThrow();
  expect(m.primaryAndShared).toHaveBeenCalledTimes(1);
  m.resolve.mockReturnValue(null);
  await expect(startAuthorization(login)).rejects.toThrow();
  expect(m.discover).not.toHaveBeenCalled();
  expect(tx.create).not.toHaveBeenCalled();
});

it("rejects ambiguous callbacks, consumes cancellations and refuses replays before token exchange", async () => {
  const { query, state } = await begin();
  const doubled = new URLSearchParams(query);
  doubled.append("state", state);
  await expect(exchangeAuthorization("custom", doubled)).rejects.toThrow();
  expect(tx.findFirstOrThrow).not.toHaveBeenCalled();
  const bound = vi.fn();
  await expect(
    exchangeAuthorization("custom", new URLSearchParams({ state, error: "access_denied" }), bound)
  ).rejects.toThrow();
  expect(bound).toHaveBeenCalledWith("login", "/dashboard");
  expect(tx.deleteMany).toHaveBeenCalledOnce();
  tx.updateMany.mockResolvedValueOnce({ count: 0 });
  await expect(exchangeAuthorization("custom", query)).rejects.toThrow();
  expect(m.grant).not.toHaveBeenCalled();
});

it("fails closed on stale or disabled providers and missing identity tokens", async () => {
  const { row, query } = await begin();
  m.resolve.mockReturnValueOnce(null);
  await expect(currentProvider(row)).rejects.toThrow();
  m.resolve.mockReturnValueOnce({ ...provider, revision: "new" });
  await expect(exchangeAuthorization("custom", query)).rejects.toThrow();
  expect(m.grant).not.toHaveBeenCalled();
  const next = await begin();
  m.grant.mockResolvedValueOnce({ claims: () => undefined });
  await expect(exchangeAuthorization("custom", next.query)).rejects.toThrow();
});

it("checks signed issuer, subject, audience, authorized party and times, dropping unverified hints", async () => {
  const valid = claims();
  for (const patch of [
    { iss: "https://other.example.org" },
    { sub: "" },
    { iat: valid.iat + 120 },
    { exp: valid.iat - 1 },
    { aud: "other" },
    { aud: ["other"] },
    { aud: [provider.clientId, "other"] },
    { azp: "other" },
  ]) {
    await expect(readIdentity(provider, { ...valid, ...patch }, "/")).rejects.toThrow();
  }
  expect(
    await readIdentity(
      provider,
      {
        ...valid,
        aud: [provider.clientId, "other"],
        azp: provider.clientId,
        email_verified: false,
        name: "",
      },
      "/"
    )
  ).toMatchObject({ email: null, name: "" });
});

it("requires a numeric Telegram ID and verifies its private chat against the current bot", async () => {
  const botId = "123456789";
  const telegram = { ...provider, id: "telegram", clientId: botId, botId } as const;
  const token = { ...claims(), aud: botId, id: 123456 };
  await expect(readIdentity(telegram, { ...token, id: -123456 }, "/")).rejects.toThrow();
  const bot = { status: "configured", botId, botToken: "example" };
  m.bot
    .mockResolvedValueOnce({ telegramConfig: { ...bot, botId: "other" } })
    .mockResolvedValue({ telegramConfig: bot });
  await expect(readIdentity(telegram, token, "/")).rejects.toThrow();
  expect(m.chat).not.toHaveBeenCalled();
  m.chat.mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true });
  await expect(readIdentity(telegram, token, "/")).rejects.toThrow();
  expect(await readIdentity(telegram, token, "/")).toMatchObject({
    subject: "opaque",
    chatId: "123456",
  });
  expect(m.chat).toHaveBeenCalledWith(bot.botToken, "123456");
});

it("loads an encrypted pending identity only with the matching expiring finish cookie", async () => {
  await expect(pendingIdentity()).rejects.toThrow();
  expect(tx.findFirstOrThrow).not.toHaveBeenCalled();
  const proof = await readIdentity(provider, claims(), "/dashboard");
  const key = "browser-reference";
  m.jar.set("rsvp-oidc-finish", key);
  await expect(pendingIdentity()).rejects.toThrow();
  expect(finishCookie()).toBe("__Host-rsvp-oidc-finish");
  m.jar.set(finishCookie(), key);
  tx.findFirstOrThrow.mockResolvedValue({ data: encryptConfig(JSON.stringify(proof)) });
  expect((await pendingIdentity()).proof).toEqual(proof);
  expect(tx.findFirstOrThrow).toHaveBeenCalledWith({
    where: {
      id: digest("oidc:pending", key),
      browserHash: digest("oidc:finish", key),
      purpose: "oidc:finish",
      expiresAt: { gt: expect.any(Date) },
    },
  });
});

it("offers linking only for an independently authenticated or matching owner", () => {
  const anonymous = { userId: null, sessionId: null };
  expect(continuationAction(anonymous, null)).toBe("register");
  expect(continuationAction(anonymous, session)).toBe("link");
  expect(continuationAction(session, null)).toBe("signin");
  expect(continuationAction(session, session)).toBe("link");
  expect(continuationAction(session, { ...session, userId: "other" })).toBe("wrong");
});
it("rejects callbacks carrying only a parent-domain browser cookie", async () => {
  const { query } = await begin(login);
  m.jar.set("rsvp-oidc", m.jar.get("__Host-rsvp-oidc")!);
  m.jar.delete("__Host-rsvp-oidc");
  await expect(exchangeAuthorization("custom", query)).rejects.toThrow();
  expect(m.grant).not.toHaveBeenCalled();
});
