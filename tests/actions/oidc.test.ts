import { beforeEach, describe, expect, it, vi } from "vitest";
import { cancelOidc, finishOidc, startOidc } from "@/app/actions/oidc";
import { authRateKey } from "@/lib/auth-rate-key";

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  pending: vi.fn(),
  finish: vi.fn(),
  receipt: vi.fn(),
  session: vi.fn(),
  remove: vi.fn(),
  clearCookie: vi.fn(),
  trusted: vi.fn(),
  ip: vi.fn(),
  captcha: vi.fn(),
  digest: vi.fn(),
  limit: vi.fn(),
}));
vi.mock("@/lib/oidc", () => ({
  startAuthorization: mocks.start,
  pendingIdentity: mocks.pending,
  finishCookieDeletion: () => ({ name: "__Host-rsvp-oidc-finish", path: "/", secure: true }),
}));
vi.mock("@/lib/oidc-account", () => ({
  finishAuthorization: mocks.finish,
  formReceipt: mocks.receipt,
}));
vi.mock("@/lib/session", () => ({ getSession: mocks.session }));
vi.mock("@/lib/db", () => ({ db: { authTransaction: { deleteMany: mocks.remove } } }));
vi.mock("next/headers", () => ({ cookies: async () => ({ delete: mocks.clearCookie }) }));
vi.mock("@/lib/clientIp", () => ({
  getClientIp: mocks.ip,
  isTrustedIpConfigured: mocks.trusted,
}));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: mocks.captcha }));
vi.mock("@/lib/login-methods", () => ({ digest: mocks.digest }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: mocks.limit }));

const row = { id: "current", browserHash: "browser", provider: "custom" };
const proof = { issuer: "https://issuer.example", subject: "host" };
const registration = { name: "Host", inviteCode: "invitation" };
const replacement = "a".repeat(64);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.pending.mockResolvedValue({ row, proof });
  mocks.finish.mockResolvedValue("/profile");
  mocks.session.mockResolvedValue(null);
  mocks.receipt.mockReturnValue("receipt");
  mocks.remove.mockResolvedValue({ count: 1 });
  mocks.trusted.mockReturnValue(false);
  mocks.ip.mockResolvedValue("192.0.2.1");
  mocks.digest.mockReturnValue("digest");
  mocks.limit.mockResolvedValue({ success: true });
});

describe("startOidc", () => {
  it("hands the selected purpose and local destination to the authorization service", async () => {
    const request = { provider: "google", purpose: "login", redirect: "/dashboard" } as const;
    const url = "https://accounts.example/authorize";
    mocks.start.mockResolvedValueOnce(url);
    expect(await startOidc(request)).toEqual({ url });
    expect(mocks.start).toHaveBeenCalledExactlyOnceWith(request);
  });

  it("does not expose provider error details", async () => {
    mocks.start.mockRejectedValueOnce(new Error("private provider details"));
    expect(await startOidc({ provider: "telegram", purpose: "register" })).toEqual({ error: true });
  });
});

describe("finishOidc", () => {
  it("allows explicit custom provider replacement without registration and restricts final navigation", async () => {
    mocks.finish.mockResolvedValueOnce("//other.example");
    expect(await finishOidc("receipt", undefined, undefined, replacement)).toEqual({
      url: "/dashboard",
    });
    expect(mocks.finish).toHaveBeenCalledExactlyOnceWith(
      row,
      proof,
      "receipt",
      undefined,
      replacement
    );
    expect(mocks.captcha).not.toHaveBeenCalled();
    expect(mocks.limit).not.toHaveBeenCalled();
  });

  it.each([
    ["google", undefined, replacement],
    ["custom", registration, replacement],
    ["custom", undefined, "short"],
    ["custom", undefined, null],
  ] as const)("rejects invalid replacement for %s", async (provider, signup, id) => {
    mocks.pending.mockResolvedValueOnce({ row: { ...row, provider }, proof });
    expect(await finishOidc("receipt", signup, undefined, id as string)).toEqual({ error: true });
    expect(mocks.finish).not.toHaveBeenCalled();
    expect(mocks.captcha).not.toHaveBeenCalled();
  });

  it("normalizes registration and checks CAPTCHA before both registration limits", async () => {
    mocks.trusted.mockReturnValue(true);
    const input = { name: " Host ", inviteCode: " invitation " };
    expect(await finishOidc("receipt", input, "challenge")).toEqual({ url: "/profile" });
    expect(mocks.captcha).toHaveBeenCalledExactlyOnceWith("register", "challenge");
    expect(mocks.captcha).toHaveBeenCalledBefore(mocks.limit);
    expect(mocks.digest).toHaveBeenCalledExactlyOnceWith(
      "oidc:signup",
      proof.issuer,
      proof.subject
    );
    expect(mocks.limit.mock.calls).toEqual([
      [authRateKey("ip", "register", "192.0.2.1"), 3, 3600],
      [authRateKey("id", "register", "digest"), 3, 3600],
    ]);
    expect(mocks.finish).toHaveBeenCalledExactlyOnceWith(
      row,
      proof,
      "receipt",
      registration,
      undefined
    );
  });

  it("limits only the provider identity without a trusted proxy and stops on rejection", async () => {
    mocks.limit.mockResolvedValueOnce({ success: false });
    expect(await finishOidc("receipt", registration)).toEqual({ error: true });
    expect(mocks.ip).not.toHaveBeenCalled();
    expect(mocks.limit).toHaveBeenCalledExactlyOnceWith(
      authRateKey("id", "register", "digest"),
      3,
      3600
    );
    expect(mocks.finish).not.toHaveBeenCalled();
  });

  it("rejects an empty name or failed CAPTCHA before consuming a registration", async () => {
    expect(await finishOidc("receipt", { ...registration, name: "  " })).toEqual({ error: true });
    expect(mocks.captcha).not.toHaveBeenCalled();
    mocks.captcha.mockRejectedValueOnce(new Error("invalid challenge"));
    expect(await finishOidc("receipt", registration)).toEqual({ error: true });
    expect(mocks.limit).not.toHaveBeenCalled();
    expect(mocks.finish).not.toHaveBeenCalled();
  });

  it("returns a generic error if the pending identity is no longer valid", async () => {
    mocks.pending.mockRejectedValueOnce(new Error("expired"));
    expect(await finishOidc("receipt")).toEqual({ error: true });
    expect(mocks.finish).not.toHaveBeenCalled();
  });
});

describe("cancelOidc", () => {
  it.each([
    [null, "/auth/sign-in"],
    [{ sessionId: "active" }, "/profile"],
  ] as const)("removes only the browser-bound completion for session %j", async (session, url) => {
    mocks.session.mockResolvedValueOnce(session);
    expect(await cancelOidc("receipt")).toEqual({ url });
    expect(mocks.receipt).toHaveBeenCalledExactlyOnceWith(row.id, session?.sessionId);
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith({
      where: { id: row.id, browserHash: row.browserHash, purpose: "oidc:finish" },
    });
    expect(mocks.clearCookie).toHaveBeenCalledExactlyOnceWith({
      name: "__Host-rsvp-oidc-finish",
      path: "/",
      secure: true,
    });
    expect(mocks.remove).toHaveBeenCalledBefore(mocks.clearCookie);
  });

  it("leaves the current proof intact when an older tab cancels", async () => {
    expect(await cancelOidc("stale")).toEqual({ error: true });
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.clearCookie).not.toHaveBeenCalled();
  });

  it("leaves the cookie intact when another request already removed the proof", async () => {
    mocks.remove.mockResolvedValueOnce({ count: 0 });
    expect(await cancelOidc("receipt")).toEqual({ error: true });
    expect(mocks.clearCookie).not.toHaveBeenCalled();
  });

  it("does not expose persistence errors or clear a cookie after a failed removal", async () => {
    mocks.remove.mockRejectedValueOnce(new Error("database details"));
    expect(await cancelOidc("receipt")).toEqual({ error: true });
    expect(mocks.clearCookie).not.toHaveBeenCalled();
  });
});
