// #1055 root cause: outage alerts were skipped for every site using Apprise email, before the
// configured SMTP fallback was considered.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { encryptConfig } from "@/lib/crypto";
import { sendSystemEmail } from "@/lib/email";

const m = vi.hoisted(() => ({
  config: {} as Record<string, string>,
  sendMail: vi.fn(),
  apprise: vi.fn(),
}));
vi.mock("@/lib/config", () => ({
  getFreshSystemConfigMap: async () => m.config,
  getSystemConfigMap: async () => m.config,
}));
vi.mock("@/lib/apprise/gateways", async (original) => ({
  ...(await original<typeof import("@/lib/apprise/gateways")>()),
  sendGateway: m.apprise,
}));
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail: m.sendMail, close: vi.fn() }) },
}));
const to = "admin@example.test";
const mail = { to, subject: "Alert", text: "Outage", html: "Outage" };
const alert = (independent: boolean, allowed = true) =>
  sendSystemEmail(mail, { independent, authorize: async () => allowed });

beforeEach(() => {
  vi.stubEnv("ENCRYPTION_KEY", "test-encryption-key-that-is-at-least-32-bytes");
  for (const name of [
    "SMTP_HOST",
    "SMTP_USER",
    "SMTP_PASS",
    "EMAIL_PROVIDER",
    "APPRISE_API_URL",
    "APPRISE_API_AUTH",
    "APPRISE_EMAIL_URL",
  ])
    vi.stubEnv(name, "");
  const server = "https://apprise.example.test";
  m.config = {
    email_provider: "apprise",
    email_from: "site@example.test",
    smtp_host: "smtp.example.test",
    apprise_api_url: server,
    apprise_email_url: encryptConfig(
      JSON.stringify({
        server,
        channel: "email",
        raw: "mailtos://user:pass@example.test?mode=starttls",
      })
    ),
  };
  m.sendMail.mockReset().mockResolvedValue({ accepted: [to], rejected: [] });
  m.apprise.mockReset().mockResolvedValue({ status: "accepted" });
});
afterEach(() => vi.unstubAllEnvs());

it("sends an outage alert through the SMTP fallback without trying Apprise", async () => {
  expect(await alert(true)).toEqual({ status: "accepted" });
  expect(m.sendMail).toHaveBeenCalledOnce();
  expect(m.apprise).not.toHaveBeenCalled();
});
it("skips an outage alert when Apprise is the only route", async () => {
  m.config.smtp_host = "";
  expect(await alert(true)).toMatchObject({ status: "skipped" });
  expect(m.apprise).not.toHaveBeenCalled();
});
it("still uses Apprise for other alerts", async () => {
  expect(await alert(false)).toEqual({ status: "accepted" });
  expect(m.apprise).toHaveBeenCalledOnce();
  expect(m.sendMail).not.toHaveBeenCalled();
});
it("rechecks the recipient before the fallback sends", async () => {
  await alert(true, false).catch(() => {});
  expect(m.sendMail).not.toHaveBeenCalled();
});
