// #877 root cause: baseline seeding created SYSTEM as ADMIN, preventing bootstrap.
// Setup must prove the configured email, serialize promotion, and need no invite/seed.
import "@/tests/helpers/english-request-locale";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  user: { count: vi.fn(), update: vi.fn(), findUnique: vi.fn(), upsert: vi.fn() },
  transaction: vi.fn(),
  execute: vi.fn(),
  challenge: vi.fn(),
  mail: vi.fn(),
  captcha: vi.fn(),
  rate: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  db: {
    // #984: the site language lookup (i18n/installation.ts).
    systemConfig: { findUnique: vi.fn().mockResolvedValue(null) },
    user: m.user,
    $transaction: m.transaction,
  },
}));
vi.mock("@/lib/session", () => ({ getSession: vi.fn(async () => null) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: vi.fn(), set: vi.fn() }),
  headers: async () => ({ get: vi.fn() }),
}));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: m.captcha }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: m.rate }));
vi.mock("@/lib/login-delivery", () => ({ enqueueProof: m.mail }));
vi.mock("@/lib/email", () => ({
  sendMagicLinkEmail: m.mail,
  checkEmailService: async () => "ready",
}));
vi.mock("@/lib/sms", () => ({ sendMagicLinkSms: vi.fn() }));
vi.mock("@/lib/auth", async (original) => ({
  ...(await original<typeof import("@/lib/auth")>()),
  requestLogin: async (email: string, redirect: string, intent: string) => ({
    id: "flow",
    challenge: intent
      ? { record: { userId: "initial" }, ...(await m.challenge(email, redirect, intent)) }
      : null,
  }),
}));
import { hasRealAdmin, matchesInitialAdminEmail } from "@/lib/admin-promotion";
import { getSetupState } from "@/lib/setup-state";
import { startAdminSetupAction } from "@/app/actions/auth";
const guest = { id: "initial", email: "owner@example.test", role: "GUEST", name: null };
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("INITIAL_ADMIN_EMAIL", " owner@example.test ");
  vi.stubEnv("TRUSTED_IP_HEADER", "");
  m.transaction.mockImplementation(async (run) => run({ user: m.user, $executeRaw: m.execute }));
  m.user.count.mockResolvedValue(0);
  m.user.findUnique.mockResolvedValue(guest);
  m.user.update.mockImplementation(async ({ data }) => ({ ...guest, ...data }));
  m.rate.mockResolvedValue({ success: true });
  m.challenge.mockResolvedValue({
    link: "https://example.test/auth/verify?token=fixture",
    code: "012345",
  });
});
afterEach(() => vi.unstubAllEnvs());
describe("#877 initial administrator", () => {
  it("discovers setup without exposing the configured email", async () => {
    expect(await getSetupState()).toEqual({ required: true, configured: true });
    vi.stubEnv("INITIAL_ADMIN_EMAIL", "");
    expect(await getSetupState()).toEqual({ required: true, configured: false });
    m.user.count.mockResolvedValue(1);
    expect(await getSetupState()).toEqual({ required: false, configured: false });
  });
  it("excludes only SYSTEM from the real-admin check and matches configured email", async () => {
    expect(matchesInitialAdminEmail(" OWNER@EXAMPLE.TEST ")).toBe(true);
    expect(matchesInitialAdminEmail("other@example.test")).toBe(false);
    expect(matchesInitialAdminEmail(null)).toBe(false);
    expect(await hasRealAdmin()).toBe(false);
    expect(m.user.count).toHaveBeenCalledWith({ where: { role: "ADMIN", id: { not: "system" } } });
    m.user.count.mockResolvedValue(1);
    expect(await hasRealAdmin()).toBe(true);
  });
});
describe("#877 setup request", () => {
  it("issues proof without assigning a role or installing an invite", async () => {
    expect(await startAdminSetupAction("OWNER@example.test", "Owner", "captcha")).toMatchObject({
      success: true,
    });
    expect(m.captcha).toHaveBeenCalledWith("register", "captcha");
    expect(m.user.upsert).toHaveBeenCalledWith({
      where: { email: guest.email },
      create: { email: guest.email, role: "GUEST" },
      update: {},
    });
    expect(m.challenge).toHaveBeenCalledWith(
      guest.email,
      "/admin",
      JSON.stringify({ registrationName: "Owner", initialAdminSetup: true })
    );
    expect(m.mail).toHaveBeenCalled();
    expect(m.user.update).not.toHaveBeenCalled();
  });
  it.each(["other@example.test", "owner@example.test"])(
    "does not disclose eligibility for %s",
    async (email) => {
      m.user.count.mockResolvedValue(1);
      expect(await startAdminSetupAction(email, "Owner")).toEqual({
        success: true,
        flowId: "flow",
      });
      expect(m.user.upsert).not.toHaveBeenCalled();
      expect(m.mail).not.toHaveBeenCalled();
    }
  );
  it("does nothing without configured admin email", async () => {
    vi.stubEnv("INITIAL_ADMIN_EMAIL", "");
    expect(await startAdminSetupAction(guest.email, "Owner")).toEqual({
      success: true,
      flowId: "flow",
    });
    expect(m.user.upsert).not.toHaveBeenCalled();
  });
  it("queues a retry without granting privileges or disclosing delivery status", async () => {
    expect(await startAdminSetupAction(guest.email, "Owner")).toEqual({
      success: true,
      flowId: "flow",
    });
    expect(m.mail).toHaveBeenCalledOnce();
    expect(m.user.update).not.toHaveBeenCalled();
  });
  it("rejects invalid input, rate limits and CAPTCHA failures", async () => {
    expect(await startAdminSetupAction("bad", "")).toMatchObject({ success: false });
    m.rate.mockResolvedValue({ success: false, reset: new Date() });
    expect(await startAdminSetupAction(guest.email, "Owner")).toMatchObject({ success: false });
    m.captcha.mockRejectedValue(new Error("captcha failed"));
    await expect(startAdminSetupAction(guest.email, "Owner")).rejects.toThrow("captcha failed");
    expect(m.user.upsert).not.toHaveBeenCalled();
  });
});
