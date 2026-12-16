import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSendMail = vi.fn().mockImplementation(async (mail) => ({
  messageId: "test-id",
  accepted: mail.bcc ?? [mail.to],
  rejected: [],
}));
const mockVerify = vi.fn().mockResolvedValue(true);
const mockCreateTransport = vi.fn().mockReturnValue({ sendMail: mockSendMail, verify: mockVerify });

vi.mock("nodemailer", () => ({
  default: { createTransport: mockCreateTransport },
}));

const mockSystemConfigFindMany = vi.fn().mockResolvedValue([]);
const mockSystemConfigFindUnique = vi.fn().mockResolvedValue(null);
vi.mock("@/lib/db", () => ({
  db: {
    systemConfig: {
      findMany: () => mockSystemConfigFindMany(),
      findUnique: (args: unknown) => mockSystemConfigFindUnique(args),
    },
  },
}));

const mockFetch = vi.fn().mockResolvedValue({
  ok: true,
  json: async () => ({ ok: true, success: true }),
  text: async () => "OK",
});
vi.stubGlobal("fetch", mockFetch);

// Import after mocking
const loadModule = () => import("@/lib/email");

describe("lib/email.ts", () => {
  beforeEach(() => {
    vi.resetModules();
    mockSendMail.mockClear();
    mockVerify.mockClear();
    mockVerify.mockResolvedValue(true);
    mockCreateTransport.mockClear();
    mockSystemConfigFindMany.mockClear();
    mockSystemConfigFindMany.mockResolvedValue([]);
    mockSystemConfigFindUnique.mockClear();
    mockSystemConfigFindUnique.mockResolvedValue(null);
    mockFetch.mockClear();

    delete process.env.SMTP_HOST;
    delete process.env.SMTP_PORT;
    delete process.env.SMTP_SECURE;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    delete process.env.EMAIL_FROM;
    delete process.env.EMAIL_PROVIDER;
    delete process.env.CLOUDFLARE_WORKER_EMAIL_URL;
    delete process.env.CLOUDFLARE_WORKER_API_SECRET;
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
    delete process.env.CLOUDFLARE_API_TOKEN;
    delete process.env.APPRISE_API_URL;
    delete process.env.APPRISE_EMAIL_URL;
  });

  describe("console fallback (no config)", () => {
    it("logs to console instead of sending when no provider is configured", async () => {
      const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const { sendMagicLinkEmail } = await loadModule();
      await sendMagicLinkEmail(
        "user@example.com",
        "http://localhost:3000/auth/verify?token=abc",
        "en-US"
      );
      expect(consoleSpy).toHaveBeenCalledWith(
        "[email:dev]",
        expect.objectContaining({ to: "user@example.com" })
      );
      expect(mockSendMail).not.toHaveBeenCalled();
      expect(mockFetch).not.toHaveBeenCalled();
      consoleSpy.mockRestore();
    });
  });

  describe("SMTP transport (SMTP_HOST set)", () => {
    beforeEach(() => {
      process.env.SMTP_HOST = "smtp.example.com";
      process.env.SMTP_PORT = "587";
      process.env.SMTP_SECURE = "false";
      process.env.SMTP_USER = "user@example.com";
      process.env.SMTP_PASS = "secret";
    });

    it("creates nodemailer transport with correct options", async () => {
      const { sendMagicLinkEmail } = await loadModule();
      await sendMagicLinkEmail(
        "user@example.com",
        "http://localhost:3000/auth/verify?token=abc",
        "en-US"
      );
      expect(mockCreateTransport).toHaveBeenCalledWith(
        expect.objectContaining({
          host: "smtp.example.com",
          port: 587,
          secure: false,
        })
      );
    });

    it("calls sendMail with correct to and subject for magic link", async () => {
      const { sendMagicLinkEmail } = await loadModule();
      await sendMagicLinkEmail(
        "user@example.com",
        "http://localhost:3000/auth/verify?token=abc",
        "en-US",
        "012345"
      );
      expect(mockSendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: "user@example.com",
          subject: "Your sign-in link and code for RSVP to Me",
          html: expect.stringContaining("http://localhost:3000/auth/verify?token=abc"),
          text: expect.stringContaining("012345"),
        })
      );
    });

    it("sends RSVP confirmation with edit link in body", async () => {
      const { createEmailNotificationAdapter } = await loadModule();
      const { createTransportContext } = await import("@/lib/notifications/transport");
      const adapter = await createEmailNotificationAdapter();
      const outcomes = await adapter.deliver(
        {
          kind: "confirmation",
          id: "msg-confirm-1",
          options: {
            guestName: "Alice",
            eventTitle: "Wine Night",
            eventSlug: "wine-night",
            status: "GOING",
            editToken: "tok123",
            startAt: new Date("2026-07-04T19:00:00Z"),
          },
        },
        [{ recipientId: "r-1", destination: "guest@example.com", locale: "en-US" }],
        createTransportContext()
      );
      expect(outcomes).toEqual([{ status: "accepted" }]);
      expect(mockSendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          bcc: ["guest@example.com"],
          html: expect.stringContaining("tok123"),
        })
      );
    });

    it("sends blast email to BCC list", async () => {
      const { createEmailNotificationAdapter } = await loadModule();
      const { createTransportContext } = await import("@/lib/notifications/transport");
      const adapter = await createEmailNotificationAdapter();
      const outcomes = await adapter.deliver(
        {
          kind: "event_update",
          id: "msg-blast-1",
          eventTitle: "Wine Night",
          eventSlug: "wine-night",
          body: "Can't wait!",
          hostName: "Bob",
        },
        [
          { recipientId: "r-1", destination: "a@example.com", locale: "en-US" },
          { recipientId: "r-2", destination: "b@example.com", locale: "en-US" },
        ],
        createTransportContext()
      );
      expect(outcomes).toEqual([{ status: "accepted" }, { status: "accepted" }]);
      expect(mockSendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          bcc: ["a@example.com", "b@example.com"],
        })
      );
    });
  });

  describe("Retired Cloudflare Worker transport (CLOUDFLARE_WORKER_EMAIL_URL set)", () => {
    beforeEach(() => {
      process.env.CLOUDFLARE_WORKER_EMAIL_URL = "https://email-worker.example.com";
      process.env.CLOUDFLARE_WORKER_API_SECRET = "worker-secret";
    });

    it("blocks delivery without calling the retired worker or falling back to SMTP", async () => {
      process.env.SMTP_HOST = "smtp.example.com";
      const { sendMagicLinkEmail } = await loadModule();
      await expect(
        sendMagicLinkEmail(
          "user@example.com",
          "http://localhost:3000/auth/verify?token=abc",
          "en-US"
        )
      ).rejects.toThrow("Email could not be sent");
      expect(mockFetch).not.toHaveBeenCalled();
      expect(mockSendMail).not.toHaveBeenCalled();
    });
  });

  describe("Cloudflare Email REST API transport (EMAIL_PROVIDER=cloudflare_api)", () => {
    beforeEach(() => {
      process.env.EMAIL_PROVIDER = "cloudflare_api";
      process.env.CLOUDFLARE_ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
      process.env.CLOUDFLARE_API_TOKEN = "cf-api-token";
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ ok: true, success: true }),
        text: async () => "OK",
      });
    });

    it("uses Cloudflare Email REST API when Account ID and API token are set", async () => {
      const { sendMagicLinkEmail } = await loadModule();
      await sendMagicLinkEmail(
        "user@example.com",
        "http://localhost:3000/auth/verify?token=abc",
        "en-US"
      );
      expect(mockFetch).toHaveBeenCalledWith(
        "https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/email/sending/send",
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({
            Authorization: "Bearer cf-api-token",
          }),
          body: expect.stringContaining("user@example.com"),
        })
      );
      expect(mockSendMail).not.toHaveBeenCalled();
    });

    it("falls back to SMTP when Cloudflare Email REST API returns 401", async () => {
      process.env.SMTP_HOST = "smtp.example.com";
      mockFetch.mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({ success: false }),
        text: async () => "Unauthorized",
      });

      const { sendMagicLinkEmail } = await loadModule();
      await sendMagicLinkEmail(
        "user@example.com",
        "http://localhost:3000/auth/verify?token=abc",
        "en-US"
      );

      expect(mockFetch).toHaveBeenCalled();
      expect(mockSendMail).toHaveBeenCalled();
    });
  });

  describe("Database Configuration Priority", () => {
    beforeEach(() => {
      process.env.SMTP_HOST = "smtp.example.com";
      process.env.CLOUDFLARE_WORKER_EMAIL_URL = "https://email-worker.example.com";
      process.env.CLOUDFLARE_WORKER_API_SECRET = "worker-secret";
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ ok: true, success: true }),
        text: async () => "OK",
      });
    });

    it("blocks when database still selects retired email_provider: 'cloudflare'", async () => {
      mockSystemConfigFindMany.mockResolvedValue([
        { key: "email_provider", value: "cloudflare" },
        { key: "cloudflare_worker_email_url", value: "https://db-worker.example.com" },
        {
          key: "cloudflare_worker_api_secret",
          value: (await import("@/lib/crypto")).encryptConfig("db-secret"),
        },
      ]);

      const { sendMagicLinkEmail } = await loadModule();
      await expect(
        sendMagicLinkEmail(
          "user@example.com",
          "http://localhost:3000/auth/verify?token=abc",
          "en-US"
        )
      ).rejects.toThrow("Email could not be sent");

      expect(mockFetch).not.toHaveBeenCalled();
      expect(mockSendMail).not.toHaveBeenCalled();
    });

    it("prioritizes database email_provider: 'smtp' over environment variables", async () => {
      mockSystemConfigFindMany.mockResolvedValue([
        { key: "email_provider", value: "smtp" },
        { key: "smtp_host", value: "db-smtp.example.com" },
        { key: "smtp_port", value: "25" },
        { key: "smtp_secure", value: "false" },
      ]);

      const { sendMagicLinkEmail } = await loadModule();
      await sendMagicLinkEmail(
        "user@example.com",
        "http://localhost:3000/auth/verify?token=abc",
        "en-US"
      );

      expect(mockCreateTransport).toHaveBeenCalledWith(
        expect.objectContaining({
          host: "db-smtp.example.com",
          port: 25,
        })
      );
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("prioritizes database email_provider: 'cloudflare_api' over environment variables", async () => {
      mockSystemConfigFindMany.mockResolvedValue([
        { key: "email_provider", value: "cloudflare_api" },
        { key: "cloudflare_account_id", value: "0123456789abcdef0123456789abcdef" },
        {
          key: "cloudflare_api_token",
          value: (await import("@/lib/crypto")).encryptConfig("db-api-token"),
        },
      ]);

      const { sendMagicLinkEmail } = await loadModule();
      await sendMagicLinkEmail(
        "user@example.com",
        "http://localhost:3000/auth/verify?token=abc",
        "en-US"
      );

      expect(mockFetch).toHaveBeenCalledWith(
        "https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/email/sending/send",
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({
            Authorization: "Bearer db-api-token",
          }),
          body: expect.stringContaining("user@example.com"),
        })
      );
      expect(mockSendMail).not.toHaveBeenCalled();
    });
  });

  describe("testEmailConfig", () => {
    it("handles console provider fallback", async () => {
      const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const { testEmailConfig } = await loadModule();
      const res = await testEmailConfig("admin@example.com", {
        provider: "console",
        from: "noreply@example.com",
        smtp: { port: 587, secure: false },
        cloudflare: {},
      });
      expect(res.success).toBe(true);
      expect(consoleSpy).toHaveBeenCalledWith("[email:dev-test]", expect.any(Object));
      consoleSpy.mockRestore();
    });

    it("handles SMTP connection success", async () => {
      const { testEmailConfig } = await loadModule();
      const res = await testEmailConfig("admin@example.com", {
        provider: "smtp",
        from: "noreply@example.com",
        smtp: { host: "smtp.example.com", port: 587, secure: false, user: "u", pass: "p" },
        cloudflare: {},
      });
      expect(res.success).toBe(true);
      expect(mockVerify).toHaveBeenCalled();
      expect(mockSendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: "admin@example.com",
          subject: "Test Email from RSVP to Me",
        })
      );
    });

    it("handles SMTP connection verification failure", async () => {
      mockVerify.mockRejectedValue(new Error("Handshake failed"));
      const { testEmailConfig } = await loadModule();
      const res = await testEmailConfig("admin@example.com", {
        provider: "smtp",
        from: "noreply@example.com",
        smtp: { host: "smtp.example.com", port: 587, secure: false },
        cloudflare: {},
      });
      expect(res.success).toBe(false);
      expect(res.error).toBe(
        "SMTP connection failed. Check your host, port, credentials, and network settings."
      );
      expect(mockSendMail).not.toHaveBeenCalled();
    });

    it("handles SMTP message sending failure", async () => {
      mockSendMail.mockRejectedValue(new Error("SMTP send failed"));
      const { testEmailConfig } = await loadModule();
      const res = await testEmailConfig("admin@example.com", {
        provider: "smtp",
        from: "noreply@example.com",
        smtp: { host: "smtp.example.com", port: 587, secure: false },
        cloudflare: {},
      });
      expect(res.success).toBe(false);
      expect(res.error).toBe(
        "SMTP connection failed. Check your host, port, credentials, and network settings."
      );
      expect(mockVerify).toHaveBeenCalled();
      expect(mockSendMail).toHaveBeenCalled();
    });

    it("handles Cloudflare Email REST API send success", async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ ok: true, success: true }),
        text: async () => "OK",
      });
      const { testEmailConfig } = await loadModule();
      const res = await testEmailConfig("admin@example.com", {
        provider: "cloudflare_api",
        from: "noreply@example.com",
        smtp: { port: 587, secure: false },
        cloudflare: { accountId: "0123456789abcdef0123456789abcdef", apiToken: "db-api-token" },
      });
      expect(res.success).toBe(true);
      expect(mockFetch).toHaveBeenCalledWith(
        "https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/email/sending/send",
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({
            Authorization: "Bearer db-api-token",
          }),
          body: expect.stringContaining("admin@example.com"),
        })
      );
    });

    it("handles Cloudflare Email REST API failure (e.g. 400) without falling back to SMTP", async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 400,
        text: async () => "Bad Request details",
      });
      const { testEmailConfig, sendSavedEffectiveEmailTestNoFallback } = await loadModule();
      const res = await testEmailConfig("admin@example.com", {
        provider: "cloudflare_api",
        from: "noreply@example.com",
        smtp: { host: "smtp.example.com", port: 587, secure: false },
        cloudflare: { accountId: "0123456789abcdef0123456789abcdef", apiToken: "db-api-token" },
      });
      expect(res.success).toBe(false);
      expect(res.error).toBe(
        "Cloudflare REST API request failed. Verify your Account ID, API Token, and sender configuration."
      );
      expect(mockSendMail).not.toHaveBeenCalled();

      const cleanupTest = await sendSavedEffectiveEmailTestNoFallback("admin@example.com", {
        email_provider: "cloudflare_api",
        email_from: "noreply@example.com",
        cloudflare_account_id: "0123456789abcdef0123456789abcdef",
        cloudflare_api_token: (await import("@/lib/crypto")).encryptConfig("db-api-token"),
        smtp_host: "smtp.example.com",
      });
      expect(cleanupTest.success).toBe(false);
      expect(mockSendMail).not.toHaveBeenCalled();
    });
  });
});
