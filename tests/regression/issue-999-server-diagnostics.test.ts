// #999/#986 root cause: these server paths logged raw exceptions or forwarded
// provider strings. Capture all console arguments, including non-JSON output.
import "@/tests/helpers/english-request-locale";
import { format } from "node:util";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { digest, budget } from "@/lib/login-methods";
const callbacks = vi.hoisted(() => [] as Array<() => Promise<void>>);
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: (fn: () => Promise<void>) => callbacks.push(fn),
}));
vi.mock("@/lib/login-methods", async (original) => ({
  ...(await original<typeof import("@/lib/login-methods")>()),
  eligible: async () => true,
}));
const m = vi.hoisted(() => ({
  setting: vi.fn(),
  config: vi.fn(),
  user: vi.fn(),
  issue: vi.fn(),
  verify: vi.fn(),
  limit: vi.fn(),
  email: vi.fn(),
  welcome: vi.fn(),
  backup: vi.fn(),
  remove: vi.fn(),
  guard: vi.fn(),
  catalog: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  db: {
    systemConfig: { findUnique: m.setting, findMany: vi.fn(async () => []) },
    // Setup is closed: only an open one checks the email service first.
    user: { findUnique: m.user, create: async () => ({ id: "new-user" }), count: async () => 1 },
    welcomeReference: { create: vi.fn() },
    magicToken: { findFirst: async () => ({}) },
    authFlow: { findUnique: async () => ({ source: "sms", identifierHash: digest("sms", phone) }) },
  },
}));
vi.mock("@/lib/config", () => ({
  getSystemConfigMap: m.config,
  getFreshSystemConfigMap: m.config,
  isChannelEnabled: async () => true,
}));
vi.mock("@/lib/auth", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth")>()),
  requestLogin: async (value: string) => {
    const c = await m.issue();
    return {
      id: "a".repeat(48),
      challenge: c
        ? {
            ...c,
            record: {
              channel: value.includes("@") ? "email" : "sms",
              destination: value,
              userId: "u",
              type: "LOGIN",
            },
          }
        : null,
    };
  },
  verifySignInCode: m.verify,
}));
vi.mock("@/lib/auth-guards", () => ({ assertAdmin: m.guard, assertHostOrCohost: vi.fn() }));
vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({ userId: "test", role: "HOST" })),
}));
vi.mock("@/lib/backup", () => ({ runBackup: m.backup, deleteBackup: m.remove }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: m.limit }));
vi.mock("@/lib/email", async (orig) => ({
  ...(await orig<typeof import("@/lib/email")>()),
  sendMagicLinkEmail: m.email,
  sendWelcomeEmail: m.welcome,
}));
vi.mock("@/lib/effect-catalog", () => ({
  effectCatalogSize: m.catalog,
  getLibraryIconSummaries: m.catalog,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: vi.fn() }),
  headers: async () => new Headers({ "x-real-ip": "203.0.113.17" }),
}));
import {
  sendMagicLinkAction,
  verifySignInCodeAction,
  startAdminSetupAction,
  registerHostAction,
} from "@/app/actions/auth";
import { isOpenRegistrationActive } from "@/lib/auth";
import { createAdminUser, createBackupAction, deleteBackupAction } from "@/app/actions/admin";
import { BackupError } from "@/lib/backup-error";
import { testEmailConfig } from "@/lib/email";
import { sendMagicLinkSms, sendSavedEffectiveSmsTestNoFallback } from "@/lib/sms";
import { assertCaptcha } from "@/lib/captcha";
import { GET } from "@/app/api/effects/search/route";
import { getEditorIconSummaries } from "@/lib/editor-icon-summaries";
import { authRateKey } from "@/lib/auth-rate-key";

const email = "canary@example.test",
  phone = "+15550123456",
  token = "PRIVATE_CANARY",
  ip = "203.0.113.17";
const failure = () =>
  Object.assign(new Error([email, phone, token, ip].join(" ")), {
    cause: { code: "ECONNREFUSED", host: ip },
    code: token,
    stderr: token,
    stdout: token,
    cmd: "pg_dump " + token,
    meta: { phone },
    stack: "    at " + token,
  });
const output: string[] = [];
const lines = () => output.map((line) => JSON.parse(line));
const events = () => lines().map((line) => line.message);
beforeEach(() => {
  vi.clearAllMocks();
  output.length = 0;
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("TRUSTED_IP_HEADER", "");
  vi.stubEnv("TURNSTILE_SITE_KEY", "");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "");
  vi.stubEnv("TWILIO_ACCOUNT_SID", "");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "");
  vi.stubEnv("SMS_PROVIDER", "");
  vi.stubEnv("APPRISE_API_URL", "");
  vi.stubEnv("APPRISE_SMS_URL", "");
  m.setting.mockResolvedValue(null);
  m.config.mockResolvedValue({});
  m.limit.mockResolvedValue({ success: true });
  m.issue.mockResolvedValue(null);
  m.user.mockResolvedValue(null);
  for (const name of ["error", "warn", "log", "debug", "info"] as const)
    vi.spyOn(console, name).mockImplementation((...args) => {
      output.push(format(...args));
    });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const secret of [token, phone, ip, email, "pg_dump " + token])
    expect(output.join("\n")).not.toContain(secret);
  expect(events()).not.toContain("logging.invalid_event");
});
it("reports one safe backup result and keeps authorization outside operational catches", async () => {
  m.backup.mockRejectedValueOnce(new BackupError("pg_dump", Object.assign(failure(), { code: 2 })));
  expect(await createBackupAction()).toEqual({ success: false });
  expect(lines()).toEqual([
    expect.objectContaining({
      message: "backup.failed",
      meta: {
        phase: "manual",
        reason: "pg_dump",
        error: "Error",
        exitCode: 2,
        code: "ECONNREFUSED",
      },
    }),
  ]);
  m.remove.mockRejectedValueOnce(failure());
  expect(await deleteBackupAction(token)).toEqual({ success: false });
  m.guard.mockRejectedValueOnce(new Error("Unauthorized"));
  await expect(createBackupAction()).rejects.toThrow("Unauthorized");
  expect(events()).toEqual(["backup.failed", "admin.backup_delete_failed"]);
});
it("keeps welcome delivery best-effort", async () => {
  m.welcome.mockRejectedValueOnce(failure());
  expect(await createAdminUser({ email, role: "GUEST" })).toEqual({
    success: true,
    welcomeEmailSent: false,
  });
  expect(events()).toEqual(["admin.welcome_failed"]);
});
it("retains registration fallback and covers email and SMS sign-in failures", async () => {
  vi.stubEnv("OPEN_REGISTRATION", "true");
  m.setting.mockRejectedValueOnce(failure());
  expect(await isOpenRegistrationActive()).toBe(true);
  m.issue.mockResolvedValue({ link: token, code: "123456" });
  m.email.mockRejectedValueOnce(failure());
  vi.stubEnv("SMS_PROVIDER", "apprise");
  vi.stubEnv("APPRISE_API_URL", "http://apprise:8000");
  vi.stubEnv("APPRISE_SMS_URL", "msgbird://" + "a".repeat(25) + "/+15559999999");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(failure()));
  for (const id of [email, phone])
    expect(await sendMagicLinkAction(id)).toEqual({ success: true, flowId: expect.any(String) });
  for (const callback of callbacks.splice(0)) await callback();
  expect(events()).toEqual([
    "auth.registration_config_failed",
    "auth.delivery_failed",
    "auth.delivery_failed",
  ]);
  expect(
    lines()
      .slice(1)
      .map((l) => l.meta.channel)
  ).toEqual(["email", "sms"]);
});
it("keeps SMS configuration fallbacks and redacts gateway test failures", async () => {
  m.config.mockRejectedValue(failure());
  await expect(sendMagicLinkSms(phone, token, "en-US")).rejects.toThrow(
    "SMS transport unconfigured"
  );
  expect(events()).toEqual(["sms.config_failed", "sms.unconfigured"]);

  const fetch = vi
    .fn()
    .mockRejectedValueOnce(failure())
    .mockResolvedValueOnce(new Response(token, { status: 403 }));
  vi.stubGlobal("fetch", fetch);
  vi.stubEnv("SMS_PROVIDER", "apprise");
  vi.stubEnv("APPRISE_API_URL", "http://apprise:8000");
  vi.stubEnv("APPRISE_SMS_URL", "msgbird://" + "a".repeat(25) + "/+15559999999");
  for (let i = 0; i < 2; i++)
    expect(await sendSavedEffectiveSmsTestNoFallback(phone, {})).toEqual({ success: false });
});
it("reports unavailable instead of a successful console test in production", async () => {
  const result = await testEmailConfig(email, {
    provider: "console",
    from: email,
    smtp: { port: 587, secure: false },
    cloudflare: {},
  });
  expect(result).toEqual({ success: false, error: expect.stringContaining("email provider") });
  expect(events()).toEqual(["email.test_unavailable"]);
});
it("retries CAPTCHA outages and never logs provider-controlled codes", async () => {
  vi.stubEnv("TURNSTILE_SITE_KEY", token);
  vi.stubEnv("TURNSTILE_SECRET_KEY", token);
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(failure())
    .mockRejectedValueOnce(failure())
    .mockResolvedValueOnce(Response.json({ success: false, "error-codes": [token, email] }));
  vi.stubGlobal("fetch", fetch);
  for (let i = 0; i < 2; i++) await expect(assertCaptcha("signin", token)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(lines().map((l) => l.meta.reason)).toEqual([
    "siteverify_unavailable",
    "challenge_rejected",
  ]);
});
it("separates catalog diagnostics from the HTTP record", async () => {
  m.catalog.mockRejectedValue(failure());
  const res = await GET(
    new NextRequest("http://localhost/api/effects/search?eventId=test&q=" + token)
  );
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual({ error: "search_failed" });
  expect(await getEditorIconSummaries(["noto:cat"], [])).toEqual([]);
  expect(events()).toEqual(["effects.search_failed", "http.request", "effects.summaries_failed"]);
  expect(lines()[1].requestId).toBe(res.headers.get("x-request-id"));
});
it("shares the setup and registration key, separates purposes and normalizes before hashing", async () => {
  vi.stubEnv("TRUSTED_IP_HEADER", "x-real-ip");
  m.limit.mockResolvedValue({ success: false });
  await startAdminSetupAction(email, "Guest");
  await registerHostAction(email, "Guest", "");
  const registrationIp = authRateKey("ip", "register", ip);
  expect(m.limit.mock.calls).toEqual([
    [registrationIp, 3, 3600],
    [registrationIp, 3, 3600],
  ]);
  m.limit.mockClear().mockResolvedValue({ success: true });
  await sendMagicLinkAction(email.toUpperCase());
  await verifySignInCodeAction("+1 (555) 012-3456", "123456", "a".repeat(48));
  expect(m.limit.mock.calls).toEqual([
    [authRateKey("ip", "magic-link", ip), 20, 600],
    [authRateKey("id", "magic-link", budget("email", email)), 5, 600],
    [authRateKey("ip", "signin-code", ip), 20, 600],
    [authRateKey("id", "signin-code", budget("sms", phone)), 10, 600],
  ]);
  expect(events()).toEqual([]);
});
it("fails closed before database access when there is no secret", async () => {
  vi.stubEnv("ENCRYPTION_KEY", "");
  vi.stubEnv("SESSION_SECRET", "");
  await expect(sendMagicLinkAction(email)).rejects.toThrow();
  await expect(verifySignInCodeAction(email, "123456", "a".repeat(48))).rejects.toThrow();
  await expect(registerHostAction(email, "Guest", "")).rejects.toThrow();
  expect(m.issue).not.toHaveBeenCalled();
  expect(m.verify).not.toHaveBeenCalled();
  expect(m.limit).not.toHaveBeenCalled();
});
