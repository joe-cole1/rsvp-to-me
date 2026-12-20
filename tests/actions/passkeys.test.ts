import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startPasskeyAction, finishPasskeyAction } from "@/app/actions/passkeys";
import { LOCALE_COOKIE } from "@/i18n/config";
import { digest } from "@/lib/login-methods";

const m = vi.hoisted(() => ({
  headers: vi.fn(),
  get: vi.fn(),
  set: vi.fn(),
  session: vi.fn(),
  writeSession: vi.fn(),
  begin: vi.fn(),
  finish: vi.fn(),
  limit: vi.fn(),
  trusted: vi.fn(),
  ip: vi.fn(),
  adopt: vi.fn(),
  writeLocale: vi.fn(),
  notify: vi.fn(),
}));
vi.mock("next/headers", () => ({
  headers: m.headers,
  cookies: async () => ({ get: m.get, set: m.set }),
}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/login-methods", () => ({ digest: (...parts: string[]) => JSON.stringify(parts) }));
vi.mock("@/lib/method-policy", () => ({}));
vi.mock("@/lib/passkeys", async (original) => ({
  ...(await original<typeof import("@/lib/passkeys")>()),
  beginPasskey: m.begin,
  finishPasskey: m.finish,
}));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: m.limit }));
vi.mock("@/lib/clientIp", () => ({ isTrustedIpConfigured: m.trusted, getClientIp: m.ip }));
vi.mock("@/lib/session", () => ({ getSession: m.session, writeSessionCookie: m.writeSession }));
vi.mock("@/lib/login-delivery", () => ({ enqueue: m.notify }));
vi.mock("@/i18n/server", () => ({
  getRequestLocale: async () => "es-ES",
  getRequestTranslator: async () => () => "Clave de acceso",
}));
vi.mock("@/i18n/preferences", () => ({
  adoptLoginLocale: m.adopt,
  writeLocaleCookie: m.writeLocale,
}));

const origin = "https://party.example.org";
const owner = { userId: "host", sessionId: "session" };
const flowId = "a".repeat(48);
const response = { id: "credential" };
const login = { purpose: "login" };
const cookie = "__Host-rsvp-passkey";
const binding = "b".repeat(64);
const browser = digest("passkey", binding);
const renewed = { session: { sessionId: "new" }, user: { id: "host", preferredLocale: "nl-NL" } };

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
  m.headers.mockResolvedValue(new Headers({ origin }));
  m.get.mockImplementation((name: string) => (name === cookie ? { value: binding } : undefined));
  m.session.mockResolvedValue(null);
  m.limit.mockResolvedValue({ success: true });
  m.trusted.mockReturnValue(false);
  m.ip.mockResolvedValue("192.0.2.4");
  m.begin.mockResolvedValue({ flowId });
});
afterEach(() => {
  vi.unstubAllEnvs();
});

it.each([
  null,
  "https://party.example.org:444",
  "https://other.example.org",
  "http://party.example.org",
])("rejects a missing or mismatched origin %s before starting or finishing", async (value) => {
  m.headers.mockResolvedValue(new Headers(value ? { origin: value } : {}));
  expect(await startPasskeyAction(login)).toBeNull();
  expect(await finishPasskeyAction(flowId, response)).toBe(false);
  expect(m.limit).not.toHaveBeenCalled();
  expect(m.begin).not.toHaveBeenCalled();
  expect(m.finish).not.toHaveBeenCalled();
  expect(m.set).not.toHaveBeenCalled();
});

it.each([
  [origin, cookie, true],
  ["http://localhost:3000", "rsvp-passkey", false],
] as const)(
  "issues a browser binding with host-appropriate flags for %s",
  async (url, name, secure) => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", url);
    m.headers.mockResolvedValue(new Headers({ origin: url }));
    m.get.mockReturnValue({ value: "malformed" });
    expect(await startPasskeyAction(login)).toEqual({ flowId });
    expect(m.set).toHaveBeenCalledWith(name, expect.stringMatching(/^[a-f0-9]{64}$/), {
      path: "/",
      httpOnly: true,
      secure,
      sameSite: "strict",
    });
    expect(m.begin).toHaveBeenCalledWith(
      login,
      null,
      digest("passkey", m.set.mock.calls[0][1]),
      url
    );
  }
);

it("reuses the binding but never scopes discoverable login to the current signed-in user", async () => {
  m.session.mockResolvedValue(owner);
  await startPasskeyAction(login);
  expect(m.set).not.toHaveBeenCalled();
  expect(m.begin).toHaveBeenCalledWith(login, null, browser, origin);
  expect(m.limit).toHaveBeenCalledWith(digest("passkey", "begin", "user", "host"), 30, 60);
  expect(m.limit).toHaveBeenCalledWith(digest("passkey", "begin", browser), 30, 600);
  expect(m.ip).not.toHaveBeenCalled();
  const check = { purpose: "check", methodId: "selected" };
  await startPasskeyAction(check);
  expect(m.begin).toHaveBeenCalledWith(check, owner, browser, origin);
});

it("bounds anonymous starts even with no cookie and no trusted proxy", async () => {
  m.get.mockReturnValue(undefined);
  m.limit.mockResolvedValue({ success: false });
  expect(await startPasskeyAction(login)).toBeNull();
  expect(m.limit).toHaveBeenCalledWith(digest("passkey", "begin", "anonymous"), 300, 60);
  expect(m.set).not.toHaveBeenCalled();
  expect(m.begin).not.toHaveBeenCalled();
});

it.each([
  [true, "ip"],
  [false, "browser"],
] as const)(
  "blocks a denied finish budget (trusted IP %s, rejected %s)",
  async (trusted, scope) => {
    m.trusted.mockReturnValue(trusted);
    if (scope === "ip") {
      m.limit.mockResolvedValueOnce({ success: false });
      expect(await finishPasskeyAction(flowId, response)).toBe(false);
      expect(m.limit).toHaveBeenCalledTimes(1);
      expect(m.limit).toHaveBeenCalledWith(
        digest("passkey", "finish", "ip", "192.0.2.4"),
        120,
        600
      );
    } else {
      m.limit.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: false });
      expect(await finishPasskeyAction(flowId, response)).toBe(false);
      expect(m.limit).toHaveBeenCalledWith(digest("passkey", "finish", "anonymous"), 300, 60);
      expect(m.limit).toHaveBeenCalledWith(digest("passkey", "finish", browser), 30, 600);
    }
    expect(m.finish).not.toHaveBeenCalled();
    expect(m.writeSession).not.toHaveBeenCalled();
  }
);

it("blocks anonymous finish after per-IP passes and before checking browser", async () => {
  m.trusted.mockReturnValue(true);
  m.limit.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: false });
  expect(await finishPasskeyAction(flowId, response)).toBe(false);
  expect(m.limit).toHaveBeenNthCalledWith(
    1,
    digest("passkey", "finish", "ip", "192.0.2.4"),
    120,
    600
  );
  expect(m.limit).toHaveBeenNthCalledWith(2, digest("passkey", "finish", "anonymous"), 300, 60);
  expect(m.limit).toHaveBeenCalledTimes(2);
  expect(m.finish).not.toHaveBeenCalled();
  expect(m.writeSession).not.toHaveBeenCalled();
});

it("does not create a replacement binding for an unbound finish", async () => {
  m.get.mockReturnValue(undefined);
  expect(await finishPasskeyAction(flowId, response)).toBe(false);
  expect(m.set).not.toHaveBeenCalled();
  expect(m.finish).not.toHaveBeenCalled();
});

it("rejects invalid requests and IDs before allocating a ceremony", async () => {
  expect(await startPasskeyAction({ ...login, methodId: "wrong" })).toBeNull();
  expect(await finishPasskeyAction("invalid", response)).toBe(false);
  expect(m.session).not.toHaveBeenCalled();
});

it("keeps invalid, expired and exceptional verification failures indistinguishable", async () => {
  m.begin.mockRejectedValue(new Error("unavailable"));
  m.finish.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("verification failed"));
  expect(await startPasskeyAction(login)).toBeNull();
  expect(await finishPasskeyAction(flowId, response)).toBe(false);
  expect(await finishPasskeyAction(flowId, response)).toBe(false);
  expect(m.writeSession).not.toHaveBeenCalled();
  expect(m.notify).not.toHaveBeenCalled();
});

it("completes an identity check in the bound session without replacing it", async () => {
  m.session.mockResolvedValue(owner);
  m.finish.mockResolvedValue({ kind: "check" });
  expect(await finishPasskeyAction(flowId, response)).toBe(true);
  expect(m.finish).toHaveBeenCalledWith(
    flowId,
    response,
    owner,
    browser,
    origin,
    "Clave de acceso"
  );
  expect(m.writeSession).not.toHaveBeenCalled();
  expect(m.adopt).not.toHaveBeenCalled();
  expect(m.notify).not.toHaveBeenCalled();
});

it("writes the renewed session and sends a localized notice to every verified target on enrollment", async () => {
  m.session.mockResolvedValue(owner);
  const notices = [{ service: "email" }, { service: "sms" }];
  m.finish.mockResolvedValue({ kind: "enroll", session: renewed, notices });
  expect(await finishPasskeyAction(flowId, response)).toBe(true);
  expect(m.writeSession).toHaveBeenCalledWith(renewed.session);
  expect(m.notify).toHaveBeenCalledTimes(2);
  for (const target of notices)
    expect(m.notify).toHaveBeenCalledWith({ userId: owner.userId, target, locale: "nl-NL" });
  expect(m.adopt).not.toHaveBeenCalled();
});

it.each(["nl-NL", null])("adopts the login locale only when provided (%s)", async (locale) => {
  m.get.mockImplementation((name: string) => ({
    value: name === LOCALE_COOKIE ? "de-DE" : binding,
  }));
  m.adopt.mockResolvedValue(locale);
  m.finish.mockResolvedValue({ kind: "login", session: renewed });
  expect(await finishPasskeyAction(flowId, response)).toBe(true);
  expect(m.writeSession).toHaveBeenCalledWith(renewed.session);
  expect(m.adopt).toHaveBeenCalledWith(renewed.user, "de-DE");
  if (locale) expect(m.writeLocale).toHaveBeenCalledWith(locale);
  else expect(m.writeLocale).not.toHaveBeenCalled();
  expect(m.notify).not.toHaveBeenCalled();
});
