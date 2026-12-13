import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import {
  discoverProvider,
  passkeyOrigin,
  providerPatch,
  providerCallbackUrl,
  publicMethods,
  resolveProvider,
} from "@/lib/oidc-config";
import { providerTransport, permittedAddress, safeEndpoint } from "@/lib/oidc-network";
import { encryptConfig } from "@/lib/crypto";

const network = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup: network.lookup }));
vi.mock("node:https", () => ({ request: network.request }));

const issuer = "https://identity.example.org/realm";
const atom = {
  id: "custom",
  issuer,
  clientId: "app",
  secret: "example",
  label: "Acme",
  enabled: true,
  scopes: "openid profile",
} as const;
const url = new URL(issuer);
const addresses = [{ address: "203.1.1.10", family: 4 }];
const metadata = {
  issuer,
  authorization_endpoint: issuer + "/authorize",
  token_endpoint: issuer + "/token",
  jwks_uri: issuer + "/keys",
  token_endpoint_auth_methods_supported: ["client_secret_basic"],
  code_challenge_methods_supported: ["S256"],
};
function respond(data: unknown, code = 200) {
  network.request.mockImplementationOnce((_options, callback) => {
    return Object.assign(new EventEmitter(), {
      end: () =>
        callback(
          Object.assign(Readable.from([Buffer.from(JSON.stringify(data))]), {
            statusCode: code,
            headers: { "content-type": "application/json" },
          })
        ),
    });
  });
}
beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://events.example.org/");
  vi.stubEnv("OIDC_PRIVATE_ORIGIN", "");
  network.lookup.mockReset().mockResolvedValue(addresses);
  network.request.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

it("derives WebAuthn and callback domains solely from the configured origin", () => {
  expect(passkeyOrigin({})).toEqual({
    origin: "https://events.example.org",
    rpID: "events.example.org",
  });
  expect(providerCallbackUrl("google")).toBe(
    "https://events.example.org/auth/oidc/google/callback"
  );
  expect(passkeyOrigin({ passkeys_enabled: "false" })).toBeNull();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
  expect(passkeyOrigin({})?.rpID).toBe("localhost");
  for (const invalid of [
    "http://events.example.org",
    "https://events.example.org/path",
    "https://user@events.example.org",
    "bad",
  ]) {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", invalid);
    expect(passkeyOrigin({})).toBeNull();
    expect(() => providerCallbackUrl("google")).toThrow();
  }
});

it("publishes labels only and binds secrets to the exact issuer and client", () => {
  const active = providerPatch(atom, {});
  expect(publicMethods(active)).toEqual({
    passkeys: true,
    providers: [{ id: "custom", label: "Acme" }],
  });
  expect(resolveProvider("custom", active)?.clientSecret).toBe(atom.secret);
  const patches: Record<string, string>[] = [
    { oidc_custom_enabled: "false" },
    { oidc_custom_client_id: "other" },
    { oidc_custom_issuer: "https://other.example.org" },
    { oidc_custom_secret: "corrupted" },
    { oidc_custom_scopes: "openid offline_access" },
  ];
  for (const patch of patches)
    expect(resolveProvider("custom", { ...active, ...patch })).toBeNull();
  expect(() =>
    providerPatch({ ...atom, secret: "", issuer: "https://other.example.org" }, active)
  ).toThrow();
  expect(() => providerPatch({ ...atom, issuer: "https://appleid.apple.com" }, active)).toThrow();
  expect(() => providerPatch({ ...atom, issuer: "https://accounts.google.com" }, active)).toThrow();
});

it("requires the matching enabled Telegram bot", () => {
  const bot = {
    telegram_bot_id: "123456789",
    telegram_bot_username: "test_bot",
    telegram_bot_token: encryptConfig("123456789:" + "a".repeat(35)),
  };
  const settings = {
    ...bot,
    ...providerPatch({ ...atom, id: "telegram", clientId: bot.telegram_bot_id }, bot),
  };
  expect(resolveProvider("telegram", settings)?.botId).toBe(bot.telegram_bot_id);
  expect(resolveProvider("telegram", { ...settings, telegram_bot_id: "987654321" })).toBeNull();
  expect(resolveProvider("telegram", { ...settings, telegram_enabled: "false" })).toBeNull();
});

it("permits private network addresses only on the operator's exact HTTPS origin", () => {
  expect(permittedAddress(url, "10.2.3.4")).toBe(false);
  vi.stubEnv("OIDC_PRIVATE_ORIGIN", url.origin);
  expect(permittedAddress(url, "10.2.3.4")).toBe(true);
  expect(permittedAddress(url, "fd00::1")).toBe(true);
  expect(permittedAddress(new URL(url.origin + ":8443"), "10.2.3.4")).toBe(false);
  for (const bad of [
    "127.0.0.1",
    "::1",
    "169.254.169.254",
    "::ffff:127.0.0.1",
    "::FFFF:10.0.0.1",
    "fe80::1",
    "not-an-ip",
  ])
    expect(permittedAddress(url, bad)).toBe(false);
  expect(safeEndpoint(new URL("http://identity.example.org"))).toBe(false);
  expect(safeEndpoint(new URL("https://203.1.1.10:8443"))).toBe(false);
  expect(safeEndpoint(new URL("https://identity.example.org:8443"))).toBe(false);
});

it("rejects mixed DNS answers, redirects and untrusted endpoints", async () => {
  const fetch = providerTransport(new Set([url.origin]));
  const options = { method: "GET", redirect: "manual", body: undefined, headers: {} } as const;
  await expect(fetch(issuer, { ...options, signal: AbortSignal.abort() })).rejects.toThrow();
  expect(network.lookup).not.toHaveBeenCalled();
  network.lookup.mockResolvedValueOnce([...addresses, { address: "127.0.0.1", family: 4 }]);
  await expect(fetch(issuer, options)).rejects.toThrow();
  await expect(fetch("https://other.example.org", options)).rejects.toThrow();
  expect(network.request).not.toHaveBeenCalled();
  respond({}, 302);
  await expect(fetch(issuer, options)).rejects.toThrow();
  expect(network.request).toHaveBeenCalledTimes(1);
});

it("shares discovery for five minutes per revision and always probes fresh keys for admin tests", async () => {
  const settings = providerPatch(atom, {});
  const provider = resolveProvider("custom", settings)!;
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    respond(metadata);
    const [first, second] = await Promise.all([
      discoverProvider(provider),
      discoverProvider(provider),
    ]);
    expect(second).toBe(first);
    expect(network.request).toHaveBeenCalledTimes(1);
    clock.mockReturnValue(now + 299_999);
    expect(await discoverProvider(provider)).toBe(first);
    respond(metadata);
    respond({ keys: [] });
    await expect(discoverProvider(provider, true)).rejects.toThrow();
    expect(network.request).toHaveBeenCalledTimes(3);
    expect(await discoverProvider(provider)).toBe(first);
    clock.mockReturnValue(now + 300_000);
    respond({ ...metadata, code_challenge_methods_supported: [] });
    await expect(discoverProvider(provider)).rejects.toThrow();
    respond(metadata);
    const fresh = await discoverProvider(provider);
    expect(fresh).not.toBe(first);
    expect(network.request).toHaveBeenCalledTimes(5);
    const off = {
      ...settings,
      ...providerPatch({ ...atom, secret: "", enabled: false }, settings),
    };
    const restored = resolveProvider("custom", {
      ...off,
      ...providerPatch({ ...atom, secret: "" }, off),
    })!;
    expect(restored.revision).not.toBe(provider.revision);
    respond(metadata);
    expect(await discoverProvider(restored)).not.toBe(fresh);
    expect(network.request).toHaveBeenCalledTimes(6);
  } finally {
    clock.mockRestore();
  }
});

it("checks discovery and signing key reachability with S256 and DNS pinning", async () => {
  const cfg = resolveProvider("custom", providerPatch(atom, {}))!;
  for (const override of [
    { issuer: "https://other.example.org" },
    { code_challenge_methods_supported: ["plain"] },
    { token_endpoint: "https://other.example.org/token" },
    { jwks_uri: "http://localhost/keys" },
  ]) {
    respond({ ...metadata, ...override });
    await expect(discoverProvider(cfg)).rejects.toThrow();
  }
  respond(metadata);
  respond({ keys: [{ kty: "RSA" }] });
  const client = await discoverProvider(cfg, true);
  expect(client.serverMetadata().issuer).toBe(issuer);
  expect(network.request).toHaveBeenLastCalledWith(
    expect.objectContaining({
      path: "/realm/keys",
      hostname: addresses[0].address,
      servername: url.hostname,
      rejectUnauthorized: true,
    }),
    expect.any(Function)
  );
});
