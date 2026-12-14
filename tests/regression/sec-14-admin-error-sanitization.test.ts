// SEC-14 — Verbose errors disclosed in admin config test actions.
//
// Bug (found 2026-07, security review): testEmailConfig and testSmsConfig surfaced
//   raw provider error messages (e.g. SMTP socket connection traces, raw Twilio API error messages)
//   directly to the admin client. This could leak infrastructure details or config shapes.
//
// September 2026 QC: replace the obsolete Twilio SDK mock with a fetch mock
// and isolate the template-settings database read.
//
// Fix: testEmailConfig and testSmsConfig return sanitized, high-level errors
//   to the client. The email test now also records only a safe diagnostic reason.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock nodemailer
const mockVerify = vi.fn();
const mockSendMail = vi.fn();
vi.mock("nodemailer", () => ({
  default: {
    createTransport: vi.fn(() => ({
      verify: mockVerify,
      sendMail: mockSendMail,
    })),
  },
}));

// The Twilio SDK was removed; the real transport now uses fetch. Mock that
// boundary so this regression never posts fixture credentials to Twilio.
const mockFetch = vi.fn();

vi.mock("@/lib/db", () => ({
  db: { systemConfig: { findUnique: vi.fn().mockResolvedValue(null) } },
}));

// Mock react-email render
vi.mock("@/emails/render", () => ({
  renderEmail: vi.fn(async () => ({ html: "<p>test</p>", text: "test" })),
  substitutePlaceholders: vi.fn((str) => str),
}));

// Mock config/systemConfig
vi.mock("@/lib/config", () => ({
  getSystemConfigMap: vi.fn().mockResolvedValue({}),
  isChannelEnabled: vi.fn().mockResolvedValue(true),
}));

import { testEmailConfig } from "@/lib/email";
import { sendSavedEffectiveSmsTestNoFallback } from "@/lib/sms";

describe("SEC-14: Verbose error sanitization in admin config test actions", () => {
  beforeEach(() => {
    mockVerify.mockReset();
    mockSendMail.mockReset();
    mockFetch.mockReset();
    vi.stubGlobal("fetch", mockFetch);
  });

  afterEach(() => vi.unstubAllGlobals());

  it("sanitizes raw SMTP connection and verification errors", async () => {
    // nodemailer verify throws a raw verbose socket connection error
    mockVerify.mockRejectedValue(
      new Error("connect ECONNREFUSED 10.15.2.9:25\n at TCPConnectWrap.afterConnect")
    );

    const result = await testEmailConfig("admin@example.com", {
      provider: "smtp",
      from: "noreply@example.com",
      smtp: {
        host: "smtp.internal.local",
        port: 25,
        secure: false,
      },
      cloudflare: {},
    });

    expect(result.success).toBe(false);
    expect(result.error).toBe(
      "SMTP connection failed. Check your host, port, credentials, and network settings."
    );
  });

  it("sanitizes raw SMS gateway API error messages", async () => {
    mockFetch.mockRejectedValue(
      new Error(
        "Unable to create record: Authenticity check failed for SID AC12345. Stack trace: TW9981"
      )
    );

    const result = await sendSavedEffectiveSmsTestNoFallback("+1234567890", {
      sms_provider: "apprise",
      apprise_api_url: "http://apprise:8000",
      apprise_sms_url: JSON.stringify({
        server: "http://apprise:8000",
        channel: "sms",
        raw: "msgbird://" + "a".repeat(25) + "/+1987654321",
      }),
    });

    expect(result).toEqual({ success: false });
  });
});
