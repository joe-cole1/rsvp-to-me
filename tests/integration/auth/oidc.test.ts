import "@/tests/helpers/english-request-locale";
import * as oidc from "openid-client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { db, truncateAll } from "../helpers/db";
import { startOidc, finishOidc } from "@/app/actions/oidc";
import { providerPatch } from "@/lib/oidc-config";
import { exchangeAuthorization, pendingIdentity, type OidcStart } from "@/lib/oidc";
import { completeAuthorization, formReceipt } from "@/lib/oidc-account";
import { newSession } from "@/lib/login-methods";
import { oidcRegressionCases } from "@/tests/regression/issue-1017-oidc.integration";

const m = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  session: null as { sessionId: string; userId: string } | null,
  fetch: vi.fn<oidc.CustomFetch>(),
  notice: vi.fn(),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => ({ value: m.jar.get(name) }),
    set: (name: string, value: string) => m.jar.set(name, value),
    delete: ({ name }: { name: string }) => m.jar.delete(name),
  }),
}));
vi.mock("@/lib/session", () => ({
  SESSION_TTL: 604800,
  getSession: async () => m.session,
  writeSessionCookie: async (session: NonNullable<typeof m.session>) => {
    m.session = session;
  },
}));
vi.mock("@/lib/login-delivery", () => ({ enqueue: m.notice }));
vi.mock("@/lib/oidc-network", async (original) => ({
  ...(await original<typeof import("@/lib/oidc-network")>()),
  providerTransport: () => m.fetch,
}));

// Only replace the network. Discovery, PKCE, code exchange and asymmetric
// signature validation all run through the production OpenID client.
const issuer = "https://accounts.google.com",
  clientId = "test-client";
const keys = () =>
  crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    false,
    ["sign", "verify"]
  );
const trusted = keys();
const contact = "verified@example.test";
async function begin(
  claims: Record<string, string | number | boolean> = {},
  input: OidcStart = { provider: "google", purpose: "login" },
  untrusted = false
) {
  const pair = await trusted;
  const signingKey = untrusted ? await keys() : pair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  m.fetch.mockImplementation(async (url, options) => {
    switch (new URL(url).pathname) {
      case "/.well-known/openid-configuration":
        return Response.json({
          issuer,
          authorization_endpoint: issuer + "/authorize",
          token_endpoint: issuer + "/token",
          jwks_uri: issuer + "/keys",
          code_challenge_methods_supported: ["S256"],
        });
      case "/keys":
        return Response.json({ keys: [jwk] });
      case "/token": {
        if (!(options.body instanceof URLSearchParams)) throw new Error("Expected form body");
        const verifier = options.body.get("code_verifier");
        expect(verifier).toBeTruthy();
        expect(await oidc.calculatePKCECodeChallenge(verifier!)).toBe(params.get("code_challenge"));
        const body = new URLSearchParams();
        const sign = oidc.PrivateKeyJwt(signingKey.privateKey, {
          [oidc.modifyAssertion](_header, payload) {
            Object.assign(
              payload,
              { iss: issuer, sub: "provider-subject", aud: clientId, nonce: params.get("nonce") },
              claims
            );
          },
        });
        await sign({ issuer }, { client_id: clientId }, body, new Headers());
        return Response.json({
          id_token: body.get("client_assertion"),
          access_token: "test",
          token_type: "Bearer",
        });
      }
      default:
        throw new Error("Unexpected request");
    }
  });
  const started = await startOidc(input);
  if (!("url" in started)) throw new Error("Cannot start");
  const params = new URL(started.url).searchParams;
  expect(params.get("code_challenge_method")).toBe("S256");
  expect(params.get("nonce")).toBeTruthy();
  return new URLSearchParams({ state: params.get("state")!, code: "test" });
}

beforeEach(async () => {
  await truncateAll();
  m.jar.clear();
  m.session = null;
  vi.clearAllMocks();
  vi.stubEnv("OPEN_REGISTRATION", "true");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
  vi.stubEnv("TURNSTILE_SITE_KEY", "");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "");
  vi.stubEnv("TRUSTED_IP_HEADER", "");
  const config = providerPatch(
    { id: "google", clientId, secret: "fixture", enabled: true, issuer: "", label: "", scopes: "" },
    {}
  );
  await db.systemConfig.createMany({
    data: Object.entries(config).map(([key, value]) => ({ key, value })),
  });
});
afterEach(() => vi.unstubAllEnvs());

oidcRegressionCases(begin, m);

it.each(["wrong signature", "wrong issuer", "wrong nonce", "wrong audience", "expired"] as const)(
  "rejects %s",
  async (reason) => {
    const claims = {
      "wrong signature": {},
      "wrong issuer": { iss: "https://other.example" },
      "wrong nonce": { nonce: "other" },
      "wrong audience": { aud: "other" },
      expired: { exp: 10 },
    };
    const query = await begin(claims[reason], undefined, reason === "wrong signature");
    await expect(exchangeAuthorization("google", query)).rejects.toThrow();
    expect(await db.session.count()).toBe(0);
    expect(await db.federatedIdentity.count()).toBe(0);
  }
);

it("binds callback to browser and configuration and exchanges the code once", async () => {
  const query = await begin();
  expect(m.jar.has("__Host-rsvp-oidc")).toBe(false);
  const browser = m.jar.get("rsvp-oidc")!;
  m.jar.clear();
  await expect(exchangeAuthorization("google", query)).rejects.toThrow();
  m.jar.set("rsvp-oidc", browser);
  await expect(exchangeAuthorization("telegram", query)).rejects.toThrow();
  const results = await Promise.allSettled([
    exchangeAuthorization("google", query),
    exchangeAuthorization("google", query),
  ]);
  const completed = results.filter((r) => r.status === "fulfilled");
  expect(completed).toHaveLength(1);
  await db.systemConfig.update({ where: { key: "oidc_google_enabled" }, data: { value: "false" } });
  await expect(completeAuthorization(completed[0].value)).rejects.toThrow();
  expect(await db.session.count()).toBe(0);
});

it("creates one contactless host, consumes one invitation and signs back in by issuer and subject", async () => {
  vi.stubEnv("OPEN_REGISTRATION", "false");
  await db.hostInviteCode.create({ data: { code: "INVITE", maxUses: 1 } });
  const query = await begin(
    { email: contact, email_verified: false },
    { purpose: "register", provider: "google", redirect: "//other.example" }
  );
  expect(await completeAuthorization(await exchangeAuthorization("google", query))).toBe(
    "/auth/oidc/finish"
  );
  const { row } = await pendingIdentity();
  const receipt = formReceipt(row.id);
  expect(await finishOidc(receipt, { name: "Test", inviteCode: "wrong" })).toEqual({ error: true });
  expect(await db.user.count()).toBe(0);
  const form = { name: "Test", inviteCode: "INVITE" };
  expect(await finishOidc(receipt, form)).toEqual({ url: "/dashboard" });
  expect(await finishOidc(receipt, form)).toEqual({ error: true });
  const user = await db.user.findFirstOrThrow();
  expect(user).toMatchObject({ role: "HOST", email: null, phone: null });
  expect(await db.accountLoginIdentity.count()).toBe(0);
  expect((await db.hostInviteCode.findFirstOrThrow()).uses).toBe(1);
  m.session = null;
  const login = await begin();
  expect(await completeAuthorization(await exchangeAuthorization("google", login))).toBe(
    "/dashboard"
  );
  expect(m.session).toMatchObject({ userId: user.id });
  expect(await db.user.count()).toBe(1);
});

it("requires independent proof and consent before connecting to a matching email", async () => {
  vi.stubEnv("INITIAL_ADMIN_EMAIL", contact);
  const existing = await db.user.create({ data: { email: contact, activatedAt: new Date() } });
  const method = await db.signInMethod.findFirstOrThrow({ where: { userId: existing.id } });
  await db.signInMethod.update({ where: { id: method.id }, data: { verifiedAt: new Date() } });
  const query = await begin({ email: contact, email_verified: true });
  await completeAuthorization(await exchangeAuthorization("google", query));
  const { row } = await pendingIdentity();
  expect(await finishOidc(formReceipt(row.id), { name: "Test", inviteCode: "" })).toEqual({
    error: true,
  });
  expect(await db.federatedIdentity.count()).toBe(0);
  expect(await db.session.count()).toBe(0);
  const first = await db.$transaction((tx) => newSession(tx, existing.id, method.id));
  m.session = first.session;
  expect(await finishOidc(formReceipt(row.id))).toEqual({ error: true });
  expect(await finishOidc(formReceipt(row.id, first.session.sessionId))).toEqual({
    url: "/dashboard",
  });
  expect(await db.federatedIdentity.count()).toBe(1);
  expect((await db.user.findFirstOrThrow()).role).toBe("GUEST");
  expect(m.session?.sessionId).not.toBe(first.session.sessionId);
  expect(await db.session.count()).toBe(1);
  expect(m.notice).toHaveBeenCalledOnce();
});
