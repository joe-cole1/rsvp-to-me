// Batch 1.1 regression tests (F-01, F-02, F-03):
// - F-01: assertSharedPayloadSafe matched //rsvp. and //notifications. hostnames in admin
//   alert URLs against /\/e\/|\/rsvp\b|\/notifications\b/i, dropping shared-tier alerts.
//   Keep admin URLs in the full privacy scan (no expectedAdminUrl strip) and keep the
//   dashboard fallback disabled for system alerts via allowDashboardUrl: false.
// - F-02: sendSystemEmail passed requireEnabled: !!guard to Apprise email gateway and
//   system-alerts.ts checked email_enabled !== "false", suppressing admin alerts when guest
//   email notifications were disabled; guarded SMTP entry points (primary, outage fallback,
//   and fallback after Apprise/Cloudflare rejection) must use strict delivery-policy smtpValid.
// - F-03: testEmailConfigAction resolved "••••••••" via ungrouped DB reads without .env
//   fallback, silent DB->env destination rebinding, and inactive provider lookups.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptConfig } from "@/lib/crypto";
import { assertSharedPayloadSafe } from "@/lib/notifications/channels";
import {
  createEmailNotificationAdapter,
  sendEventInviteEmail,
  sendMagicLinkEmail,
  sendSystemEmail,
  verifySavedSmtp,
} from "@/lib/email";
import { testEmailConfigAction } from "@/app/actions/admin/delivery";

const mocks = vi.hoisted(() => ({
  config: {} as Record<string, string>,
  dbRows: new Map<string, string>(),
  findMany: vi.fn(),
  isChannelEnabled: vi.fn(),
  createTransport: vi.fn(),
  verify: vi.fn(),
  sendMail: vi.fn(),
  sendApprise: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("@/lib/config", () => ({
  getFreshSystemConfigMap: async () => mocks.config,
  getSystemConfigMap: async () => mocks.config,
  isChannelEnabled: mocks.isChannelEnabled,
}));

vi.mock("@/lib/db", () => ({
  db: {
    systemConfig: {
      findMany: mocks.findMany,
    },
  },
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

vi.mock("@/lib/email-settings", () => ({
  getEmailTemplateSettings: async () => ({}),
  mergeWithDefaults: (
    _id: string,
    _overrides: Record<string, unknown>,
    _t: unknown,
    vars?: Record<string, string | undefined>
  ) => ({
    subject: vars?.eventTitle ? `Invite: ${vars.eventTitle}` : "Test email",
    body: "Body copy",
  }),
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
const ENCRYPTION_KEY = "test-encryption-key-that-is-at-least-32-bytes";

beforeEach(() => {
  vi.stubEnv("ENCRYPTION_KEY", ENCRYPTION_KEY);
  vi.stubEnv("EMAIL_PROVIDER", "");
  vi.stubEnv("SMTP_HOST", "");
  vi.stubEnv("SMTP_PORT", "");
  vi.stubEnv("SMTP_SECURE", "");
  vi.stubEnv("SMTP_USER", "");
  vi.stubEnv("SMTP_PASS", "");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "");
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "");
  vi.stubEnv("APPRISE_API_URL", "");
  vi.stubEnv("APPRISE_API_AUTH", "");
  vi.stubEnv("APPRISE_EMAIL_URL", "");
  vi.stubEnv("APPRISE_TRUSTED_PLAINTEXT_HOSTS", "");

  mocks.config = {};
  mocks.dbRows.clear();

  mocks.findMany
    .mockReset()
    .mockImplementation(async ({ where }: { where: { key: { in: string[] } } }) =>
      where.key.in
        .filter((key) => mocks.dbRows.has(key))
        .map((key) => ({ key, value: mocks.dbRows.get(key)! }))
    );
  mocks.isChannelEnabled
    .mockReset()
    .mockImplementation(async (channel: string) => mocks.config[`${channel}_enabled`] !== "false");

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

describe("F-01: assertSharedPayloadSafe allows rsvp.* / notifications.* admin URLs without stripping", () => {
  it.each([
    "https://rsvp.yourdomain.com/admin?tab=backups",
    "https://notifications.example.com/admin?tab=users",
    "http://[::1]:3000/admin?tab=backups",
    "https://[2001:db8::1]:8443/admin?tab=backups",
    "[http://[::1]:3000/admin?tab=backups]",
  ])("allows %s with allowDashboardUrl: false", (adminUrl) => {
    const body = `System alert\nA scheduled backup failed.\nDec 20, 2026 UTC\n${adminUrl}`;
    expect(
      assertSharedPayloadSafe(body, { isPublicTitle: false, allowDashboardUrl: false })
    ).toEqual({ ok: true });
    expect(assertSharedPayloadSafe(body, { isPublicTitle: false })).toEqual({ ok: true });
  });

  it("preserves benign // prose under allowDashboardUrl: false", () => {
    for (const prose of [
      "Use // for comments",
      "Use the slash marker (//) in the workshop",
      "Room A (see https://example.test:8443)",
      "Room A [see http://[::1]:3000/admin?tab=backups]",
    ]) {
      expect(
        assertSharedPayloadSafe(prose, {
          isPublicTitle: false,
          allowDashboardUrl: false,
        })
      ).toEqual({ ok: true });
    }
  });

  it.each([
    "https://rsvp.yourdomain.com/e/secret-party",
    "https://[::1]:3000/e/secret",
    "https://[::1]]:3000/e/secret",
    "https://[::1]]/admin?tab=backups",
    "[https://[::1]]]",
    "Room A (see //example.com/dashboard)",
    "Room A [see https://[::1]]:3000/admin]",
    "/dashboard",
    "/admin/../dashboard",
    "/foo/../rsvp",
    "/foo/../e/secret",
    "/foo\\..\\dashboard",
    "https://rsvp.yourdomain.com/admin/../e/secret",
    "https://rsvp.yourdomain.com/foo/../rsvp",
    "https://rsvp.yourdomain.com/foo/../dashboard",
    "https://rsvp.yourdomain.com\\e\\secret",
    "https://rsvp.yourdomain.com\\rsvp",
    "https://rsvp.yourdomain.com\\notifications",
    "https://rsvp.yourdomain.com\\dashboard",
    "https:\\\\rsvp.yourdomain.com\\e\\secret",
    "//rsvp.yourdomain.com/dashboard",
    "//example.com/dashboard",
    "//rsvp.yourdomain.com\\e\\secret",
    "//example.com\\dashboard",
    "https://rsvp.yourdomain.com/rsvp?token=abc",
    "https://rsvp.yourdomain.com/notifications",
    "https://example.com//rsvp",
    "https://example.com/%2fe%2fsecret",
    "https://rsvp.yourdomain.com/admin?tab=backups&token=abc",
    "https://@rsvp.yourdomain.com/admin?tab=backups",
    "https://user:pass@rsvp.yourdomain.com/admin?tab=backups",
  ])("still fails closed on %s", (badUrl) => {
    expect(
      assertSharedPayloadSafe(`Alert\n${badUrl}`, {
        isPublicTitle: false,
        allowDashboardUrl: false,
      })
    ).toEqual({ ok: false, violation: "private_url_or_token" });
  });

  it("blocks /dashboard when allowDashboardUrl is false or expectedDashboardUrl mismatches", () => {
    const adminUrl = "https://rsvp.yourdomain.com/admin?tab=backups";
    expect(
      assertSharedPayloadSafe(`Alert\n${adminUrl}\nhttps://rsvp.yourdomain.com/dashboard`, {
        isPublicTitle: false,
        allowDashboardUrl: false,
      })
    ).toEqual({ ok: false, violation: "private_url_or_token" });
    expect(
      assertSharedPayloadSafe("Alert\nhttps://other.example.com/dashboard", {
        isPublicTitle: false,
        expectedDashboardUrl: "https://rsvp.yourdomain.com/dashboard",
      })
    ).toEqual({ ok: false, violation: "private_url_or_token" });
  });
});

describe("F-02: system-alert emails bypass guest email_enabled=false and enforce strict SMTP validity", () => {
  const alertMail = {
    to: "admin@example.test",
    subject: "System alerts",
    text: "Backup failed",
    html: "Backup failed",
  };
  const guard = { authorize: async () => true, independent: false };

  it("delivers via SMTP when email_enabled is false", async () => {
    mocks.config = {
      email_enabled: "false",
      email_provider: "smtp",
      email_from: "noreply@example.test",
      smtp_host: "smtp.example.test",
      smtp_port: "587",
    };
    expect(await sendSystemEmail(alertMail, guard)).toEqual({ status: "accepted" });
    expect(mocks.sendMail).toHaveBeenCalledOnce();
  });

  it("delivers via Cloudflare REST API when email_enabled is false", async () => {
    mocks.config = {
      email_enabled: "false",
      email_provider: "cloudflare_api",
      email_from: "noreply@example.test",
      cloudflare_account_id: CF_ACCOUNT_A,
      cloudflare_api_token: encryptConfig("cf-token-value"),
    };
    expect(await sendSystemEmail(alertMail, guard)).toEqual({ status: "accepted" });
    expect(mocks.fetch).toHaveBeenCalledOnce();
  });

  it("delivers via Apprise email gateway when email_enabled is false", async () => {
    const server = "https://apprise.example.test";
    const gatewayRaw = "mailtos://user:pass@example.test?mode=starttls";
    mocks.config = {
      email_enabled: "false",
      email_provider: "apprise",
      email_from: "noreply@example.test",
      apprise_api_url: server,
      apprise_email_url: encryptConfig(
        JSON.stringify({ server, channel: "email", raw: gatewayRaw })
      ),
    };
    expect(await sendSystemEmail(alertMail, guard)).toEqual({ status: "accepted" });
    expect(mocks.sendApprise).toHaveBeenCalledOnce();
  });

  it("delivers independent outage alert via SMTP fallback when email_enabled is false", async () => {
    mocks.config = {
      email_enabled: "false",
      email_provider: "apprise",
      email_from: "noreply@example.test",
      smtp_host: "smtp.example.test",
      smtp_port: "587",
    };
    expect(await sendSystemEmail(alertMail, { ...guard, independent: true })).toEqual({
      status: "accepted",
    });
    expect(mocks.sendMail).toHaveBeenCalledOnce();
    expect(mocks.sendApprise).not.toHaveBeenCalled();
  });

  it.each([
    ["whitespace host", { smtp_host: "   ", smtp_port: "587" }],
    [
      "missing password with user",
      { smtp_host: "smtp.example.test", smtp_port: "587", smtp_user: "mailer", smtp_pass: "" },
    ],
    [
      "corrupt saved password on anonymous relay",
      {
        smtp_host: "smtp.example.test",
        smtp_port: "587",
        smtp_user: "",
        smtp_pass: "not-valid-v2",
      },
    ],
    ["invalid port", { smtp_host: "smtp.example.test", smtp_port: "70000" }],
  ])("skips non-operational SMTP (%s) on primary route", async (_label, smtpConfig) => {
    mocks.config = {
      email_enabled: "false",
      email_provider: "smtp",
      email_from: "noreply@example.test",
      ...smtpConfig,
    };
    expect(await sendSystemEmail(alertMail, guard)).toEqual({
      status: "skipped",
      reason: "unavailable",
    });
    expect(mocks.createTransport).not.toHaveBeenCalled();
    expect(mocks.sendMail).not.toHaveBeenCalled();
  });

  it("distinguishes non-operational Apprise local validation failure from provider rejection", async () => {
    const server = "https://apprise.example.test";
    const gatewayRaw = "mailtos://user:pass@example.test?mode=starttls";

    // Invalid sender fails emailOperational locally: neither Apprise nor SMTP may be attempted.
    mocks.config = {
      email_enabled: "false",
      email_provider: "apprise",
      email_from: "not-an-email",
      apprise_api_url: server,
      apprise_email_url: encryptConfig(
        JSON.stringify({ server, channel: "email", raw: gatewayRaw })
      ),
      smtp_host: "smtp.example.test",
      smtp_port: "587",
    };
    expect(await sendSystemEmail(alertMail, guard)).toEqual({
      status: "skipped",
      reason: "unavailable",
    });
    expect(mocks.sendApprise).not.toHaveBeenCalled();
    expect(mocks.createTransport).not.toHaveBeenCalled();
    expect(mocks.sendMail).not.toHaveBeenCalled();

    // Missing apprise_email_url fails emailOperational locally too.
    mocks.config = {
      email_enabled: "false",
      email_provider: "apprise",
      email_from: "noreply@example.test",
      apprise_api_url: server,
      smtp_host: "smtp.example.test",
      smtp_port: "587",
    };
    expect(await sendSystemEmail(alertMail, guard)).toEqual({
      status: "skipped",
      reason: "unavailable",
    });
    expect(mocks.sendApprise).not.toHaveBeenCalled();
    expect(mocks.createTransport).not.toHaveBeenCalled();
    expect(mocks.sendMail).not.toHaveBeenCalled();

    // Operational Apprise that rejects at the provider still falls back to operational SMTP.
    mocks.config = {
      email_enabled: "false",
      email_provider: "apprise",
      email_from: "noreply@example.test",
      apprise_api_url: server,
      apprise_email_url: encryptConfig(
        JSON.stringify({ server, channel: "email", raw: gatewayRaw })
      ),
      smtp_host: "smtp.example.test",
      smtp_port: "587",
    };
    mocks.sendApprise.mockResolvedValueOnce({ status: "failed", reason: "rejected" });
    expect(await sendSystemEmail(alertMail, guard)).toEqual({ status: "accepted" });
    expect(mocks.sendApprise).toHaveBeenCalledOnce();
    expect(mocks.sendMail).toHaveBeenCalledOnce();
  });

  it.each([
    ["whitespace host", { smtp_host: "   ", smtp_port: "587" }],
    [
      "corrupt saved password on anonymous relay",
      {
        smtp_host: "smtp.example.test",
        smtp_port: "587",
        smtp_user: "",
        smtp_pass: "not-valid-v2",
      },
    ],
  ])(
    "does not attempt non-operational SMTP fallback (%s) after Cloudflare or Apprise rejection",
    async (_label, smtpConfig) => {
      mocks.fetch.mockClear();
      mocks.createTransport.mockClear();
      mocks.config = {
        email_enabled: "false",
        email_provider: "cloudflare_api",
        email_from: "noreply@example.test",
        cloudflare_account_id: CF_ACCOUNT_A,
        cloudflare_api_token: encryptConfig("cf-token-value"),
        ...smtpConfig,
      };
      mocks.fetch.mockResolvedValueOnce(new Response("bad request", { status: 400 }));
      await expect(sendSystemEmail(alertMail, guard)).rejects.toThrow();
      expect(mocks.fetch).toHaveBeenCalledOnce();
      expect(mocks.createTransport).not.toHaveBeenCalled();

      mocks.sendApprise.mockClear();
      mocks.createTransport.mockClear();
      const server = "https://apprise.example.test";
      const gatewayRaw = "mailtos://user:pass@example.test?mode=starttls";
      mocks.config = {
        email_enabled: "false",
        email_provider: "apprise",
        email_from: "noreply@example.test",
        apprise_api_url: server,
        apprise_email_url: encryptConfig(
          JSON.stringify({ server, channel: "email", raw: gatewayRaw })
        ),
        ...smtpConfig,
      };
      mocks.sendApprise.mockResolvedValueOnce({ status: "failed", reason: "rejected" });
      await expect(sendSystemEmail(alertMail, guard)).rejects.toThrow();
      expect(mocks.sendApprise).toHaveBeenCalledOnce();
      expect(mocks.createTransport).not.toHaveBeenCalled();
    }
  );

  it("skips console provider for system alerts", async () => {
    mocks.config = {
      email_enabled: "false",
      email_provider: "console",
      email_from: "noreply@example.test",
    };
    expect(await sendSystemEmail(alertMail, guard)).toEqual({
      status: "skipped",
      reason: "unavailable",
    });
  });

  it("keeps guest invitations blocked by fresh Apprise and SMTP fallback toggle checks", async () => {
    const server = "https://apprise.example.test";
    const gatewayRaw = "mailtos://user:pass@example.test?mode=starttls";
    mocks.config = {
      email_enabled: "true",
      email_provider: "apprise",
      email_from: "noreply@example.test",
      apprise_api_url: server,
      apprise_email_url: encryptConfig(
        JSON.stringify({ server, channel: "email", raw: gatewayRaw })
      ),
      smtp_host: "smtp.example.test",
      smtp_port: "587",
    };
    // Simulate email_enabled flipping to false after top-level isChannelEnabled passed.
    mocks.isChannelEnabled.mockImplementationOnce(async () => {
      mocks.config.email_enabled = "false";
      return true;
    });
    await expect(
      sendEventInviteEmail("guest@example.test", {
        locale: "en-US",
        guestName: "Guest",
        hostName: "Host",
        eventTitle: "Party",
        eventSlug: "party",
        startAt: new Date("2027-01-01T18:00:00Z"),
        rsvpBaseUrl: "https://example.test/e/party/rsvp?token=abc",
        maybeEnabled: true,
      })
    ).rejects.toThrow();
    expect(mocks.sendApprise).not.toHaveBeenCalled();
    expect(mocks.sendMail).not.toHaveBeenCalled();
  });

  it("keeps guest invitations blocked on SMTP fallback after Apprise rejection when toggled off", async () => {
    const server = "https://apprise.example.test";
    const gatewayRaw = "mailtos://user:pass@example.test?mode=starttls";
    mocks.config = {
      email_enabled: "true",
      email_provider: "apprise",
      email_from: "noreply@example.test",
      apprise_api_url: server,
      apprise_email_url: encryptConfig(
        JSON.stringify({ server, channel: "email", raw: gatewayRaw })
      ),
      smtp_host: "smtp.example.test",
      smtp_port: "587",
    };
    mocks.sendApprise.mockImplementationOnce(async () => {
      mocks.config.email_enabled = "false";
      return { status: "failed", reason: "rejected" };
    });
    await expect(
      sendEventInviteEmail("guest@example.test", {
        locale: "en-US",
        guestName: "Guest",
        hostName: "Host",
        eventTitle: "Party",
        eventSlug: "party",
        startAt: new Date("2027-01-01T18:00:00Z"),
        rsvpBaseUrl: "https://example.test/e/party/rsvp?token=abc",
        maybeEnabled: true,
      })
    ).rejects.toThrow();
    expect(mocks.sendApprise).toHaveBeenCalledOnce();
    expect(mocks.createTransport).not.toHaveBeenCalled();
  });
});

describe("F-03: testEmailConfigAction uses single paired read, strict binding, and provider isolation", () => {
  it("falls back to .env SMTP_PASS when DB rows are absent and host matches (case-insensitive)", async () => {
    vi.stubEnv("SMTP_HOST", "SMTP.Env.Example.Test");
    vi.stubEnv("SMTP_PASS", "env-smtp-secret");

    const res = await testEmailConfigAction({
      provider: "smtp",
      from: "noreply@example.test",
      smtpHost: "smtp.env.example.test",
      smtpPort: "587",
      smtpUser: "mailer",
      smtpPass: "••••••••",
    });

    expect(res).toEqual({ success: true });
    expect(mocks.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "smtp.env.example.test",
        auth: { user: "mailer", pass: "env-smtp-secret" },
      })
    );
  });

  it("falls back to .env CLOUDFLARE_API_TOKEN when DB rows are absent and account matches", async () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", CF_ACCOUNT_A.toUpperCase());
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "env-cf-token");

    const res = await testEmailConfigAction({
      provider: "cloudflare_api",
      from: "noreply@example.test",
      cfAccountId: CF_ACCOUNT_A,
      cfApiToken: "••••••••",
    });

    expect(res).toEqual({ success: true });
    expect(mocks.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.fetch).toHaveBeenCalledWith(
      `https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_A}/email/sending/send`,
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer env-cf-token" }),
      })
    );
  });

  it("prefers DB secret over .env when both exist and host matches", async () => {
    vi.stubEnv("SMTP_HOST", "smtp.example.test");
    vi.stubEnv("SMTP_PASS", "env-smtp-secret");
    mocks.dbRows.set("smtp_host", "smtp.example.test");
    mocks.dbRows.set("smtp_pass", encryptConfig("db-smtp-secret"));
    // Corrupt inactive Cloudflare secret must not affect SMTP test.
    mocks.dbRows.set("cloudflare_account_id", CF_ACCOUNT_A);
    mocks.dbRows.set("cloudflare_api_token", "corrupt-token");

    const res = await testEmailConfigAction({
      provider: "smtp",
      from: "noreply@example.test",
      smtpHost: "smtp.example.test",
      smtpPort: "587",
      smtpUser: "mailer",
      smtpPass: "••••••••",
      cfAccountId: CF_ACCOUNT_B,
      cfApiToken: "••••••••",
    });

    expect(res).toEqual({ success: true });
    expect(mocks.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.findMany).toHaveBeenCalledWith({
      where: { key: { in: ["smtp_pass", "smtp_host", "smtp_auth_mode"] } },
      select: { key: true, value: true },
    });
    expect(mocks.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: { user: "mailer", pass: "db-smtp-secret" },
      })
    );
  });

  it("makes no DB secret queries when testing apprise provider", async () => {
    const server = "https://apprise.example.test";
    const gatewayRaw = "mailtos://user:pass@example.test?mode=starttls";
    mocks.config = {
      apprise_api_url: server,
      apprise_email_url: encryptConfig(
        JSON.stringify({ server, channel: "email", raw: gatewayRaw })
      ),
    };
    const res = await testEmailConfigAction({
      provider: "apprise",
      from: "noreply@example.test",
      smtpPass: "••••••••",
      cfApiToken: "••••••••",
    });
    expect(res).toEqual({ success: true });
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it("rejects an unbound DB password even when SMTP_HOST matches the test destination", async () => {
    vi.stubEnv("SMTP_HOST", "smtp.env.example.test");
    mocks.dbRows.set("smtp_pass", encryptConfig("db-smtp-secret"));
    const matchingRes = await testEmailConfigAction({
      provider: "smtp",
      from: "noreply@example.test",
      smtpHost: "smtp.env.example.test",
      smtpPort: "587",
      smtpAuthMode: "credentials",
      smtpUser: "mailer",
      smtpPass: "••••••••",
    });
    expect(matchingRes).toEqual({
      success: false,
      error: "Ui.Errors.Admin.reenterSmtpPasswordForDifferentHost",
    });
    expect(mocks.createTransport).not.toHaveBeenCalled();

    mocks.dbRows.set("smtp_host", "");
    const changedHostRes = await testEmailConfigAction({
      provider: "smtp",
      from: "noreply@example.test",
      smtpHost: "smtp.other.example.test",
      smtpPort: "587",
      smtpAuthMode: "credentials",
      smtpUser: "mailer",
      smtpPass: "••••••••",
    });
    expect(changedHostRes).toEqual({
      success: false,
      error: "Ui.Errors.Admin.reenterSmtpPasswordForDifferentHost",
    });
    expect(mocks.createTransport).not.toHaveBeenCalled();

    vi.stubEnv("SMTP_HOST", "");
    const noHostRes = await testEmailConfigAction({
      provider: "smtp",
      from: "noreply@example.test",
      smtpHost: "smtp.env.example.test",
      smtpPort: "587",
      smtpAuthMode: "credentials",
      smtpUser: "mailer",
      smtpPass: "••••••••",
    });
    expect(noHostRes).toEqual({
      success: false,
      error: "Ui.Errors.Admin.reenterSmtpPasswordForDifferentHost",
    });
    expect(mocks.createTransport).not.toHaveBeenCalled();
  });

  it("validates requested smtpAuthMode and credential pairs before connecting", async () => {
    for (const invalid of [
      { smtpAuthMode: "credentials" as const, smtpUser: "", smtpPass: "" },
      { smtpAuthMode: "credentials" as const, smtpUser: "mailer", smtpPass: "" },
      { smtpAuthMode: "none" as const, smtpUser: "mailer", smtpPass: "secret" },
      { smtpUser: "mailer", smtpPass: "" },
      { smtpUser: "", smtpPass: "secret" },
    ]) {
      const res = await testEmailConfigAction({
        provider: "smtp",
        from: "noreply@example.test",
        smtpHost: "smtp.example.test",
        smtpPort: "587",
        ...invalid,
      });
      expect(res).toEqual({
        success: false,
        error: "Ui.Errors.Admin.smtpCredentialsRequired",
      });
    }
    expect(mocks.createTransport).not.toHaveBeenCalled();
  });

  it("inherits .env SMTP_PASS for unmarked legacy empty DB rows and blocks fallback for explicit smtp_auth_mode", async () => {
    vi.stubEnv("SMTP_HOST", "smtp.env.example.test");
    vi.stubEnv("SMTP_PASS", "env-smtp-secret");
    mocks.dbRows.set("smtp_host", "");
    mocks.dbRows.set("smtp_pass", "");

    const legacyRes = await testEmailConfigAction({
      provider: "smtp",
      from: "noreply@example.test",
      smtpHost: "smtp.env.example.test",
      smtpPort: "587",
      smtpUser: "mailer",
      smtpPass: "••••••••",
    });
    expect(legacyRes).toEqual({ success: true });
    expect(mocks.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: { user: "mailer", pass: "env-smtp-secret" },
      })
    );

    mocks.createTransport.mockClear();
    mocks.dbRows.set("smtp_host", "smtp.env.example.test");
    mocks.dbRows.set("smtp_auth_mode", "credentials");
    const explicitCredsRes = await testEmailConfigAction({
      provider: "smtp",
      from: "noreply@example.test",
      smtpHost: "smtp.env.example.test",
      smtpPort: "587",
      smtpUser: "mailer",
      smtpPass: "••••••••",
    });
    expect(explicitCredsRes).toEqual({
      success: false,
      error: "Ui.Errors.Admin.reenterSmtpPasswordForDifferentHost",
    });
    expect(mocks.createTransport).not.toHaveBeenCalled();

    mocks.dbRows.set("smtp_auth_mode", "none");
    const anonWithUserRes = await testEmailConfigAction({
      provider: "smtp",
      from: "noreply@example.test",
      smtpHost: "smtp.env.example.test",
      smtpPort: "587",
      smtpUser: "mailer",
      smtpPass: "••••••••",
    });
    expect(anonWithUserRes).toEqual({
      success: false,
      error: "Ui.Errors.Admin.reenterSmtpPasswordForDifferentHost",
    });
    expect(mocks.createTransport).not.toHaveBeenCalled();
  });

  it("fails closed on corrupt DB secret and returns localized error", async () => {
    mocks.dbRows.set("smtp_host", "smtp.example.test");
    mocks.dbRows.set("smtp_pass", "corrupt-not-v2");

    const res = await testEmailConfigAction({
      provider: "smtp",
      from: "noreply@example.test",
      smtpHost: "smtp.example.test",
      smtpPort: "587",
      smtpUser: "mailer",
      smtpPass: "••••••••",
    });
    expect(res).toEqual({
      success: false,
      error: "Ui.Errors.Admin.reenterSmtpPasswordForDifferentHost",
    });
    expect(mocks.createTransport).not.toHaveBeenCalled();
  });

  it("refuses .env SMTP_PASS when DB smtp_host differs from SMTP_HOST and succeeds when they match", async () => {
    vi.stubEnv("SMTP_HOST", "other-env.example.test");
    vi.stubEnv("SMTP_PASS", "env-smtp-secret");
    mocks.dbRows.set("smtp_host", "smtp.example.test");
    mocks.dbRows.set("smtp_pass", "");

    const differingHostRes = await testEmailConfigAction({
      provider: "smtp",
      from: "noreply@example.test",
      smtpHost: "smtp.example.test",
      smtpPort: "587",
      smtpUser: "mailer",
      smtpPass: "••••••••",
    });
    expect(differingHostRes).toEqual({
      success: false,
      error: "Ui.Errors.Admin.reenterSmtpPasswordForDifferentHost",
    });
    expect(mocks.createTransport).not.toHaveBeenCalled();

    const mismatchRes = await testEmailConfigAction({
      provider: "smtp",
      from: "noreply@example.test",
      smtpHost: "other-env.example.test",
      smtpPort: "587",
      smtpUser: "mailer",
      smtpPass: "••••••••",
    });
    expect(mismatchRes).toEqual({
      success: false,
      error: "Ui.Errors.Admin.reenterSmtpPasswordForDifferentHost",
    });
    expect(mocks.createTransport).not.toHaveBeenCalled();

    mocks.dbRows.set("smtp_host", "other-env.example.test");
    const matchingRes = await testEmailConfigAction({
      provider: "smtp",
      from: "noreply@example.test",
      smtpHost: "other-env.example.test",
      smtpPort: "587",
      smtpUser: "mailer",
      smtpPass: "••••••••",
    });
    expect(matchingRes).toEqual({ success: true });
    expect(mocks.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        auth: { user: "mailer", pass: "env-smtp-secret" },
      })
    );
  });

  it("rejects incomplete explicit credentials across verifySavedSmtp, sendMagicLinkEmail, and notification adapter", async () => {
    vi.stubEnv("SMTP_HOST", "env.example.test");
    vi.stubEnv("SMTP_USER", "env-user");
    vi.stubEnv("SMTP_PASS", "env-pass");
    mocks.config = {
      email_provider: "smtp",
      email_from: "noreply@example.test",
      email_enabled: "true",
      smtp_host: "smtp.example.test",
      smtp_port: "587",
      smtp_secure: "false",
      smtp_auth_mode: "credentials",
      smtp_user: "",
      smtp_pass: "",
    };

    expect(await verifySavedSmtp()).toBe("configuration");
    await expect(
      sendMagicLinkEmail("user@example.test", "https://example.test/auth", "en-US")
    ).rejects.toThrow();
    const adapter = await createEmailNotificationAdapter();
    expect(adapter.available).toBe(false);
    expect(mocks.createTransport).not.toHaveBeenCalled();
  });

  it("returns localized errors when smtpHost or cfAccountId changes with masked secrets", async () => {
    vi.stubEnv("SMTP_HOST", "smtp.original.test");
    vi.stubEnv("SMTP_PASS", "env-smtp-secret");
    const smtpRes = await testEmailConfigAction({
      provider: "smtp",
      from: "noreply@example.test",
      smtpHost: "smtp.attacker.test",
      smtpPort: "587",
      smtpUser: "mailer",
      smtpPass: "••••••••",
    });
    expect(smtpRes).toEqual({
      success: false,
      error: "Ui.Errors.Admin.reenterSmtpPasswordForDifferentHost",
    });
    expect(mocks.createTransport).not.toHaveBeenCalled();

    mocks.dbRows.set("cloudflare_account_id", CF_ACCOUNT_A);
    mocks.dbRows.set("cloudflare_api_token", encryptConfig("db-cf-token"));
    const cfRes = await testEmailConfigAction({
      provider: "cloudflare_api",
      from: "noreply@example.test",
      cfAccountId: CF_ACCOUNT_B,
      cfApiToken: "••••••••",
    });
    expect(cfRes).toEqual({
      success: false,
      error: "Ui.Errors.Admin.reenterCloudflareApiTokenForDifferentAccount",
    });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});
