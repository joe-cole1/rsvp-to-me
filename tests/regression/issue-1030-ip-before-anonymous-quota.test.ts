// Issue #1030 — Anonymous passkey starts charged the shared site-wide
// anonymous rate-limit bucket before checking per-IP limits. With TRUSTED_IP_HEADER
// configured, a single abusive IP could exhaust the shared anonymous bucket and
// block legitimate visitors from other IPs.
//
// Fix: when TRUSTED_IP_HEADER is configured, check per-IP limits before charging
// the shared anonymous quota in `requestContext()` (passkey begin/finish). Keep
// the shared anonymous cap in place for distributed traffic and before
// per-browser checks when no trusted IP is configured (preserving ADR 0009).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { digest } from "@/lib/login-methods";

const m = vi.hoisted(() => ({
  headers: vi.fn(),
  jar: new Map<string, string>(),
  cookieSet: vi.fn(),
  session: vi.fn(),
  limit: vi.fn(),
  trusted: vi.fn(),
  ip: vi.fn(),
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
vi.mock("@/lib/rateLimit", () => ({ rateLimit: m.limit }));
vi.mock("@/lib/passkeys", async (original) => ({
  ...(await original<typeof import("@/lib/passkeys")>()),
  beginPasskey: m.begin,
  finishPasskey: m.finish,
}));
vi.mock("@/i18n/server", () => ({
  getRequestLocale: async () => "en-US",
  getRequestTranslator: async () => () => "Passkey",
}));
vi.mock("@/i18n/preferences", () => ({ adoptLoginLocale: vi.fn(), writeLocaleCookie: vi.fn() }));
vi.mock("@/lib/login-delivery", () => ({ enqueue: vi.fn() }));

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
  });

  afterEach(() => vi.unstubAllEnvs());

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

  it("checks the shared anonymous passkey cap before per-browser quotas when TRUSTED_IP_HEADER is unset", async () => {
    m.trusted.mockReturnValue(false);
    m.jar.set("__Host-rsvp-passkey", "d".repeat(64));
    m.limit.mockResolvedValueOnce({ success: false });
    expect(await startPasskeyAction({ purpose: "login" })).toBeNull();
    expect(m.limit).toHaveBeenCalledTimes(1);
    expect(m.limit).toHaveBeenCalledWith(digest("passkey", "begin", "anonymous"), 300, 60);
  });
});
