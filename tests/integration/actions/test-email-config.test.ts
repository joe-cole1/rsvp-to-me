// Batch 1.1 PostgreSQL integration regression test (F-03):
// Verifies paired SystemConfig reads, strict DB-vs-env destination binding,
// and provider isolation when switching between smtp, cloudflare_api, and apprise.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { db, truncateAll } from "../helpers/db";
import { encryptConfig } from "@/lib/crypto";
import { testEmailConfigAction } from "@/app/actions/admin/delivery";

const mocks = vi.hoisted(() => ({
  createTransport: vi.fn(),
  verify: vi.fn(),
  sendMail: vi.fn(),
  sendApprise: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("@/lib/auth-guards", () => ({
  assertAdmin: async () => ({
    userId: "admin-1",
    email: "admin@example.test",
    role: "ADMIN",
    sessionId: "sess-1",
  }),
}));

vi.mock("@/i18n/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/i18n/server")>();
  return {
    ...actual,
    getRequestLocale: async () => "en-US" as const,
    getRequestTranslator: async () => (key: string) => key,
  };
});

vi.mock("@/lib/delivery-diagnostics", () => ({
  startEmailDiagnostic: () => vi.fn(),
  startDeliveryDiagnostic: () => vi.fn(),
}));

vi.mock("@/lib/apprise/client", () => ({
  sendAppriseNotificationWithSignal: mocks.sendApprise,
}));

vi.mock("nodemailer", () => ({
  default: {
    createTransport: mocks.createTransport,
  },
}));

const CF_ACCOUNT_A = "0123456789abcdef0123456789abcdef";
const CF_ACCOUNT_B = "fedcba9876543210fedcba9876543210";

beforeEach(async () => {
  await truncateAll();
  vi.stubEnv("ENCRYPTION_KEY", "test-encryption-key-that-is-at-least-32-bytes");
  vi.stubEnv("SMTP_HOST", "");
  vi.stubEnv("SMTP_PASS", "");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "");
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "");
  vi.stubEnv("APPRISE_API_URL", "");
  vi.stubEnv("APPRISE_EMAIL_URL", "");

  mocks.verify.mockReset().mockResolvedValue(true);
  mocks.sendMail.mockReset().mockResolvedValue({ accepted: ["admin@example.test"], rejected: [] });
  mocks.createTransport.mockReset().mockReturnValue({
    verify: mocks.verify,
    sendMail: mocks.sendMail,
    close: vi.fn(),
  });
  mocks.sendApprise.mockReset().mockResolvedValue({ status: "accepted" });
  mocks.fetch.mockReset().mockResolvedValue(
    new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })
  );
  vi.stubGlobal("fetch", mocks.fetch);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("resolves paired DB secret over .env with case-insensitive host matching", async () => {
  vi.stubEnv("SMTP_HOST", "smtp.example.test");
  vi.stubEnv("SMTP_PASS", "env-smtp-pass");
  await db.systemConfig.createMany({
    data: [
      { key: "smtp_host", value: "SMTP.Example.Test" },
      { key: "smtp_pass", value: encryptConfig("db-smtp-pass") },
    ],
  });

  const res = await testEmailConfigAction({
    provider: "smtp",
    from: "noreply@example.test",
    smtpHost: "smtp.example.test",
    smtpPort: "587",
    smtpUser: "mailer",
    smtpPass: "••••••••",
  });

  expect(res).toEqual({ success: true });
  expect(mocks.createTransport).toHaveBeenCalledWith(
    expect.objectContaining({
      host: "smtp.example.test",
      auth: { user: "mailer", pass: "db-smtp-pass" },
    })
  );
});

it("isolates the active provider when switching across smtp, cloudflare_api, and apprise", async () => {
  const server = "https://apprise.example.test";
  await db.systemConfig.createMany({
    data: [
      { key: "smtp_host", value: "smtp.example.test" },
      { key: "smtp_pass", value: encryptConfig("db-smtp-pass") },
      { key: "cloudflare_account_id", value: CF_ACCOUNT_A },
      { key: "cloudflare_api_token", value: "not-valid-v2" },
      { key: "apprise_api_url", value: server },
      {
        key: "apprise_email_url",
        value: encryptConfig(
          JSON.stringify({
            server,
            channel: "email",
            raw: "mailtos://user:pass@example.test?mode=starttls",
          })
        ),
      },
    ],
  });

  // Active SMTP succeeds despite corrupt inactive Cloudflare secret.
  expect(
    await testEmailConfigAction({
      provider: "smtp",
      from: "noreply@example.test",
      smtpHost: "smtp.example.test",
      smtpPort: "587",
      smtpUser: "mailer",
      smtpPass: "••••••••",
      cfAccountId: CF_ACCOUNT_B,
      cfApiToken: "••••••••",
    })
  ).toEqual({ success: true });

  // Active Apprise succeeds despite corrupt Cloudflare secret and mismatched SMTP host.
  expect(
    await testEmailConfigAction({
      provider: "apprise",
      from: "noreply@example.test",
      smtpHost: "smtp.other.test",
      smtpPass: "••••••••",
      cfAccountId: CF_ACCOUNT_B,
      cfApiToken: "••••••••",
    })
  ).toEqual({ success: true });
  expect(mocks.sendApprise).toHaveBeenCalledOnce();

  // Switching to Cloudflare with valid DB token succeeds even if SMTP host is mismatched.
  await db.systemConfig.update({
    where: { key: "cloudflare_api_token" },
    data: { value: encryptConfig("db-cf-token") },
  });
  expect(
    await testEmailConfigAction({
      provider: "cloudflare_api",
      from: "noreply@example.test",
      smtpHost: "smtp.other.test",
      smtpPass: "••••••••",
      cfAccountId: CF_ACCOUNT_A,
      cfApiToken: "••••••••",
    })
  ).toEqual({ success: true });
  expect(mocks.fetch).toHaveBeenCalledWith(
    `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_A}/email/sending/send`,
    expect.objectContaining({
      headers: expect.objectContaining({ Authorization: "Bearer db-cf-token" }),
    })
  );
});

it("requires a DB host binding before using a masked DB password", async () => {
  vi.stubEnv("SMTP_HOST", "smtp.env.example.test");
  await db.systemConfig.create({
    data: { key: "smtp_pass", value: encryptConfig("db-smtp-pass") },
  });

  expect(
    await testEmailConfigAction({
      provider: "smtp",
      from: "noreply@example.test",
      smtpHost: "smtp.env.example.test",
      smtpPort: "587",
      smtpAuthMode: "credentials",
      smtpUser: "mailer",
      smtpPass: "••••••••",
    })
  ).toEqual({
    success: false,
    error: "Ui.Errors.Admin.reenterSmtpPasswordForDifferentHost",
  });
  expect(mocks.createTransport).not.toHaveBeenCalled();

  await db.systemConfig.create({ data: { key: "smtp_host", value: "" } });
  expect(
    await testEmailConfigAction({
      provider: "smtp",
      from: "noreply@example.test",
      smtpHost: "smtp.other.example.test",
      smtpPort: "587",
      smtpAuthMode: "credentials",
      smtpUser: "mailer",
      smtpPass: "••••••••",
    })
  ).toEqual({
    success: false,
    error: "Ui.Errors.Admin.reenterSmtpPasswordForDifferentHost",
  });
  expect(mocks.createTransport).not.toHaveBeenCalled();

  vi.stubEnv("SMTP_HOST", "");
  expect(
    await testEmailConfigAction({
      provider: "smtp",
      from: "noreply@example.test",
      smtpHost: "smtp.env.example.test",
      smtpPort: "587",
      smtpAuthMode: "credentials",
      smtpUser: "mailer",
      smtpPass: "••••••••",
    })
  ).toEqual({
    success: false,
    error: "Ui.Errors.Admin.reenterSmtpPasswordForDifferentHost",
  });
  expect(mocks.createTransport).not.toHaveBeenCalled();
});

it("uses pure .env fallback when DB rows are absent and rejects changed destination", async () => {
  vi.stubEnv("SMTP_HOST", "smtp.env.example.test");
  vi.stubEnv("SMTP_PASS", "env-smtp-pass");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", CF_ACCOUNT_A);
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "env-cf-token");

  expect(
    await testEmailConfigAction({
      provider: "smtp",
      from: "noreply@example.test",
      smtpHost: "smtp.env.example.test",
      smtpPort: "587",
      smtpUser: "mailer",
      smtpPass: "••••••••",
    })
  ).toEqual({ success: true });
  expect(mocks.createTransport).toHaveBeenCalledWith(
    expect.objectContaining({ auth: { user: "mailer", pass: "env-smtp-pass" } })
  );

  expect(
    await testEmailConfigAction({
      provider: "cloudflare_api",
      from: "noreply@example.test",
      cfAccountId: CF_ACCOUNT_A,
      cfApiToken: "••••••••",
    })
  ).toEqual({ success: true });
  expect(mocks.fetch).toHaveBeenCalledOnce();

  mocks.createTransport.mockClear();
  expect(
    await testEmailConfigAction({
      provider: "smtp",
      from: "noreply@example.test",
      smtpHost: "smtp.changed.example.test",
      smtpPort: "587",
      smtpUser: "mailer",
      smtpPass: "••••••••",
    })
  ).toEqual({
    success: false,
    error: "Ui.Errors.Admin.reenterSmtpPasswordForDifferentHost",
  });
  expect(mocks.createTransport).not.toHaveBeenCalled();
});
