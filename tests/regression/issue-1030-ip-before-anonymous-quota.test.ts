// Issue #1030 — Anonymous OIDC and passkey starts charged the shared site-wide
// anonymous rate-limit bucket before checking per-IP limits. With TRUSTED_IP_HEADER
// configured, a single abusive IP could exhaust the shared anonymous bucket and
// block legitimate visitors from other IPs.
//
// Fix: when TRUSTED_IP_HEADER is configured, check per-IP limits before charging
// the shared anonymous quota on both `startAuthorization()` (OIDC) and
// `requestContext()` (passkey begin/finish). Keep the shared anonymous cap in
// place for distributed traffic and before per-browser checks when no trusted IP
// is configured (preserving ADR 0009).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { digest } from "@/lib/login-methods";

const m = vi.hoisted(() => ({
  headers: vi.fn(),
  jar: new Map<string, string>(),
  cookieSet: vi.fn(),
  session: vi.fn(),
  limit: vi.fn(),
  primaryAndShared: vi.fn(),
  trusted: vi.fn(),
  ip: vi.fn(),
  discover: vi.fn(),
  resolve: vi.fn(),
  begin: vi.fn(),
  finish: vi.fn(),
  createTx: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: m.headers,
  cookies: async () => ({
    get: (name: string) => (m.jar.has(name) ? { value: m.jar.get(name)! } : undefined),
    set: m.cookieSet,
  }),
}));
vi.mock("@/lib/db", () => ({
  db: {
    systemConfig: { findMany: async () => [] },
    authTransaction: { create: m.createTx },
    $transaction: (work: (tx: unknown) => unknown) => work({}),
  },
}));
vi.mock("@/lib/session", () => ({ getSession: m.session, writeSessionCookie: vi.fn() }));
vi.mock("@/lib/clientIp", () => ({ isTrustedIpConfigured: m.trusted, getClientIp: m.ip }));
vi.mock("@/lib/rateLimit", () => ({
  rateLimit: m.limit,
  rateLimitPrimaryAndShared: m.primaryAndShared,
}));
vi.mock("@/lib/passkeys", async (original) => ({
  ...(await original<typeof import("@/lib/passkeys")>()),
  beginPasskey: m.begin,
  finishPasskey: m.finish,
}));
vi.mock("@/lib/oidc-config", async (original) => ({
  ...(await original<typeof import("@/lib/oidc-config")>()),
  resolveProvider: m.resolve,
  discoverProvider: m.discover,
}));
vi.mock("@/i18n/server", () => ({
  getRequestLocale: async () => "en-US",
  getRequestTranslator: async () => () => "Passkey",
}));
vi.mock("@/i18n/preferences", () => ({ adoptLoginLocale: vi.fn(), writeLocaleCookie: vi.fn() }));
vi.mock("@/lib/login-delivery", () => ({ enqueue: vi.fn() }));

import { startAuthorization } from "@/lib/oidc";
import { finishPasskeyAction, startPasskeyAction } from "@/app/actions/passkeys";

const ORIGIN = "https://events.example.org";
const FLOW_ID = "a".repeat(48);

describe("#1030: per-IP rate limits run before shared anonymous quotas", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
    m.headers.mockResolvedValue(new Headers({ origin: ORIGIN }));
    m.jar.clear();
    m.session.mockResolvedValue(null);
    m.trusted.mockReturnValue(true);
    m.ip.mockResolvedValue("198.51.100.7");
    m.limit.mockResolvedValue({ success: true });
    m.primaryAndShared.mockResolvedValue({ success: true });
    m.resolve.mockReturnValue(null);
  });

  afterEach(() => vi.unstubAllEnvs());

  it("blocks an IP-limited anonymous OIDC start without touching the shared anonymous bucket", async () => {
    m.limit.mockResolvedValueOnce({ success: false });

    await expect(startAuthorization({ provider: "custom", purpose: "login" })).rejects.toThrow(
      "Slow down"
    );

    expect(m.limit).toHaveBeenCalledTimes(1);
    expect(m.limit).toHaveBeenCalledWith(digest("oidc:start:ip", "198.51.100.7"), 20, 600);
    expect(m.discover).not.toHaveBeenCalled();
  });

  it("blocks an IP-limited anonymous passkey begin/finish without touching anonymous quota or minting cookies", async () => {
    m.limit.mockResolvedValueOnce({ success: false });
    expect(await startPasskeyAction({ purpose: "login" })).toBeNull();
    expect(m.limit).toHaveBeenCalledTimes(1);
    expect(m.limit).toHaveBeenCalledWith(
      digest("passkey", "begin", "ip", "198.51.100.7"),
      120,
      600
    );
    expect(m.cookieSet).not.toHaveBeenCalled();
    expect(m.begin).not.toHaveBeenCalled();

    m.limit.mockClear();
    m.limit.mockResolvedValueOnce({ success: false });
    expect(await finishPasskeyAction(FLOW_ID, { id: "cred" })).toBe(false);
    expect(m.limit).toHaveBeenCalledTimes(1);
    expect(m.limit).toHaveBeenCalledWith(
      digest("passkey", "finish", "ip", "198.51.100.7"),
      120,
      600
    );
    expect(m.finish).not.toHaveBeenCalled();
  });

  it("checks existing OIDC browser and shared quotas atomically when TRUSTED_IP_HEADER is unset", async () => {
    m.trusted.mockReturnValue(false);
    const cookie = "c".repeat(64);
    m.jar.set("__Host-rsvp-oidc", cookie);
    m.primaryAndShared.mockResolvedValueOnce({ success: false });

    await expect(startAuthorization({ provider: "custom", purpose: "login" })).rejects.toThrow(
      "Slow down"
    );
    expect(m.primaryAndShared).toHaveBeenCalledWith(
      { key: digest("oidc:start:browser", cookie), limit: 20, windowSeconds: 600 },
      { key: digest("oidc:anonymous", "custom"), limit: 60, windowSeconds: 60 }
    );
    expect(m.limit).not.toHaveBeenCalled();

    // Malformed cookie values (including victim user IDs or IPs) are ignored before quota lookup.
    m.primaryAndShared.mockClear();
    m.jar.set("__Host-rsvp-oidc", "victim-user-id");
    m.limit.mockResolvedValueOnce({ success: false });
    await expect(startAuthorization({ provider: "custom", purpose: "login" })).rejects.toThrow(
      "Slow down"
    );
    expect(m.primaryAndShared).not.toHaveBeenCalled();
    expect(m.limit).toHaveBeenCalledTimes(1);
    expect(m.limit).toHaveBeenCalledWith(digest("oidc:anonymous", "custom"), 60, 60);

    // Without a browser cookie, OIDC hits only the shared anonymous cap.
    m.jar.delete("__Host-rsvp-oidc");
    m.limit.mockClear();
    m.limit.mockResolvedValueOnce({ success: false });
    await expect(startAuthorization({ provider: "custom", purpose: "login" })).rejects.toThrow(
      "Slow down"
    );
    expect(m.limit).toHaveBeenCalledTimes(1);
    expect(m.limit).toHaveBeenCalledWith(digest("oidc:anonymous", "custom"), 60, 60);

    // Passkeys continue to check the shared anonymous cap before per-browser checks.
    m.jar.set("__Host-rsvp-passkey", "d".repeat(64));
    m.limit.mockClear();
    m.limit.mockResolvedValueOnce({ success: false });
    expect(await startPasskeyAction({ purpose: "login" })).toBeNull();
    expect(m.limit).toHaveBeenCalledTimes(1);
    expect(m.limit).toHaveBeenCalledWith(digest("passkey", "begin", "anonymous"), 300, 60);
  });
});
