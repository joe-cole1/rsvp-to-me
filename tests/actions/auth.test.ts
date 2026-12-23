vi.mock("@/lib/login-delivery", () => ({
  enqueueProof: vi.fn((proof, locale) => {
    const { record, code, link } = proof;
    const send =
      record.channel === "sms" ? mocks.mockSendMagicLinkSms : mocks.mockSendMagicLinkEmail;
    void Promise.resolve(send(record.destination, link, locale, code)).catch(() => {});
  }),
}));
import { authRateKey } from "@/lib/auth-rate-key";
import en from "@/messages/en-US.json";
import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the request-locale boundary; translation rendering remains the real English ICU catalog.
vi.mock("@/i18n/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/i18n/server")>();
  return { ...actual, getRequestTranslator: () => actual.getTranslator("en-US") };
});

const mocks = vi.hoisted(() => ({
  mockCreateLoginChallenge: vi.fn(),
  mockVerifySignInCode: vi.fn(),
  mockRegisterHost: vi.fn(),
  mockIsOpenRegistrationActive: vi.fn().mockResolvedValue(false),
  mockSendMagicLinkEmail: vi.fn().mockResolvedValue(undefined),
  mockSendMagicLinkSms: vi.fn().mockResolvedValue(undefined),
  mockRateLimit: vi.fn().mockResolvedValue({ success: true }),
  mockCookieGet: vi.fn(),
  mockRecipient: vi.fn().mockResolvedValue({ preferredLocale: null }),
  mockHeadersGet: vi.fn().mockReturnValue("127.0.0.1"),
  mockInstallationLocale: vi.fn(),
}));

vi.mock("@/i18n/installation", () => ({ getInstallationLocale: mocks.mockInstallationLocale }));

vi.mock("@/lib/db", () => ({
  db: {
    authFlow: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const { digest } = await import("@/lib/login-methods");
        const [source, value] = where.id.startsWith("b")
          ? ["sms", "+15551234567"]
          : where.id.startsWith("c")
            ? ["email", "host@example.com"]
            : ["email", "user@example.com"];
        return { source, identifierHash: digest(source, value) };
      },
    },
    user: { findUnique: mocks.mockRecipient },
  },
}));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  requestLogin: async (
    value: string,
    redirect: string,
    metadata: string,
    options: { source: string }
  ) => {
    const pending = await mocks.mockCreateLoginChallenge(value, redirect);
    return {
      id: "a".repeat(48),
      challenge: pending
        ? { ...pending, record: { channel: options.source, destination: value, userId: "owner" } }
        : null,
    };
  },
  verifySignInCode: mocks.mockVerifySignInCode,
  registerHost: mocks.mockRegisterHost,
  isOpenRegistrationActive: mocks.mockIsOpenRegistrationActive,
}));

vi.mock("@/lib/email", () => ({
  sendMagicLinkEmail: mocks.mockSendMagicLinkEmail,
}));

vi.mock("@/lib/sms", () => ({
  sendMagicLinkSms: mocks.mockSendMagicLinkSms,
}));

vi.mock("@/lib/rateLimit", () => ({
  rateLimit: mocks.mockRateLimit,
}));

vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({ get: mocks.mockCookieGet }),
  headers: vi.fn().mockResolvedValue({
    get: mocks.mockHeadersGet,
  }),
}));

import {
  sendMagicLinkAction,
  registerHostAction,
  verifySignInCodeAction,
} from "@/app/actions/auth";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.mockHeadersGet.mockReset().mockReturnValue("127.0.0.1");
  mocks.mockRateLimit.mockResolvedValue({ success: true });
  mocks.mockInstallationLocale.mockResolvedValue("en-US");
  // SEC-45: the per-IP sign-in limiter only runs when a trusted proxy IP is
  // configured. Default it on here so the two-tier (IP then identifier) tests
  // below exercise both limiters; individual tests override as needed.
  process.env.TRUSTED_IP_HEADER = "x-forwarded-for";
});

describe("sendMagicLinkAction", () => {
  it("returns error when identifier is too short (< 3 chars)", async () => {
    const result = await sendMagicLinkAction("ab");
    expect(result.success).toBe(false);
    expect(result.error).toContain("Invalid email or phone number format");
  });

  it("returns error when IP rate limit is exceeded", async () => {
    mocks.mockRateLimit.mockResolvedValueOnce({
      success: false,
      reset: new Date(Date.now() + 600000),
    }); // IP rate limit fails

    const result = await sendMagicLinkAction("test@example.com");
    expect(result.success).toBe(false);
    expect(result.error).toContain("Too many attempts");
  });

  it("returns error when identifier rate limit is exceeded", async () => {
    mocks.mockRateLimit
      .mockResolvedValueOnce({ success: true }) // IP rate limit passes
      .mockResolvedValueOnce({ success: false, reset: new Date(Date.now() + 600000) }); // ID rate limit fails

    const result = await sendMagicLinkAction("test@example.com");
    expect(result.success).toBe(false);
    expect(result.error).toContain("Too many attempts");
  });

  it("skips the shared per-IP limiter when no trusted proxy is configured (SEC-45)", async () => {
    // Without TRUSTED_IP_HEADER, getClientIp() collapses to loopback, so an
    // IP-keyed limiter would be one global bucket that self-DoSes all sign-ins.
    // The action must fall through to the identifier limiter only.
    delete process.env.TRUSTED_IP_HEADER;
    mocks.mockCreateLoginChallenge.mockResolvedValue({
      link: "http://localhost:3000/auth/verify?token=abc",
      code: "012345",
    });

    const result = await sendMagicLinkAction("user@example.com");

    expect(result.success).toBe(true);
    // Only the identifier limiter is consulted — no ip:*:magic-link key.
    expect(mocks.mockRateLimit).toHaveBeenCalledTimes(1);
    expect(mocks.mockRateLimit).toHaveBeenCalledWith(
      authRateKey("id", "magic-link", "email:user@example.com"),
      5,
      600
    );
  });

  it("returns success and sends nothing when user is not found (no enumeration, SEC-40)", async () => {
    mocks.mockCreateLoginChallenge.mockResolvedValue(null);

    const result = await sendMagicLinkAction("notfound@example.com");
    // Same response as a real send — must NOT reveal the account is absent.
    expect(result.success).toBe(true);
    expect(result.error).toBeUndefined();
    expect(mocks.mockSendMagicLinkEmail).not.toHaveBeenCalled();
    expect(mocks.mockSendMagicLinkSms).not.toHaveBeenCalled();
  });

  it("does not expose failure when queued delivery fails", async () => {
    mocks.mockCreateLoginChallenge.mockResolvedValue({
      link: "http://localhost:3000/auth/verify?token=abc",
      code: "012345",
    });
    mocks.mockSendMagicLinkEmail.mockRejectedValueOnce(new Error("SMTP down"));

    const result = await sendMagicLinkAction("user@example.com");
    expect(result).toEqual({ success: true, flowId: expect.any(String) });
  });

  it("sends email and returns success:true when user is found regardless of redirect", async () => {
    const link = "http://localhost:3000/auth/verify?token=abc&redirect=%2Fe%2Fpanton-wine-night";
    mocks.mockCreateLoginChallenge.mockResolvedValue({ link, code: "012345" });

    const result = await sendMagicLinkAction("host@example.com", "/e/panton-wine-night");
    expect(result.success).toBe(true);
    expect(mocks.mockSendMagicLinkEmail).toHaveBeenCalledWith(
      "host@example.com",
      link,
      "en-US",
      "012345"
    );
  });

  it("calls sendMagicLinkEmail when input is an email and user exists", async () => {
    const link = "http://localhost:3000/auth/verify?token=abc";
    mocks.mockCreateLoginChallenge.mockResolvedValue({ link, code: "012345" });

    const result = await sendMagicLinkAction("user@example.com");
    expect(result.success).toBe(true);
    expect(mocks.mockSendMagicLinkEmail).toHaveBeenCalledWith(
      "user@example.com",
      link,
      "en-US",
      "012345"
    );
  });

  it("calls sendMagicLinkSms with normalized phone when input is a phone and user exists", async () => {
    const link = "http://localhost:3000/auth/verify?token=abc";
    mocks.mockCreateLoginChallenge.mockResolvedValue({ link, code: "012345" });

    const result = await sendMagicLinkAction("+1 (555) 123-4567");
    expect(result.success).toBe(true);
    expect(mocks.mockSendMagicLinkSms).toHaveBeenCalledWith(
      "+15551234567",
      link,
      "en-US",
      "012345"
    );
  });

  it.each([
    ["5551234567", undefined],
    ["(555) 123-4567", undefined],
    ["15551234567", { source: "sms" }],
  ])("asks for the country code of %s before anything else", async (value, options) => {
    mocks.mockCreateLoginChallenge.mockResolvedValue({
      link: "http://localhost:3000/x",
      code: "1",
    });
    expect(await sendMagicLinkAction(value, undefined, null, options)).toEqual({
      success: false,
      error: en.Ui.Common.phoneCountryCode,
    });
    expect(mocks.mockRateLimit).not.toHaveBeenCalled();
    expect(mocks.mockCreateLoginChallenge).not.toHaveBeenCalled();
    expect(mocks.mockSendMagicLinkSms).not.toHaveBeenCalled();
  });
});

describe("registerHostAction", () => {
  it("asks for the country code of a new host's phone number", async () => {
    expect(await registerHostAction("5551234567", "Joe", "code123", null, "sms")).toEqual({
      success: false,
      error: en.Ui.Common.phoneCountryCode,
    });
    expect(mocks.mockRegisterHost).not.toHaveBeenCalled();
  });

  it("returns error for invalid email format", async () => {
    const result = await registerHostAction("invalid-email", "Joe", "code123");
    expect(result.success).toBe(false);
    expect(result.error).toContain("Invalid registration fields");
  });

  it("returns error when name is empty", async () => {
    const result = await registerHostAction("joe@example.com", "", "code123");
    expect(result.success).toBe(false);
    expect(result.error).toContain("Invalid registration fields");
  });

  it("returns error when IP rate limit is exceeded", async () => {
    mocks.mockRateLimit.mockResolvedValue({ success: false, reset: new Date(Date.now() + 600000) });

    const result = await registerHostAction("joe@example.com", "Joe", "code123");
    expect(result.success).toBe(false);
    expect(result.error).toContain("Too many registration attempts");
  });
  it("delegates to registerHost with parsed email, name, inviteCode on success", async () => {
    mocks.mockIsOpenRegistrationActive.mockResolvedValue(false);
    mocks.mockRegisterHost.mockResolvedValue({ success: true, flowId: "flow" });

    const result = await registerHostAction("joe@example.com", "Joe", "code123");
    expect(result.success).toBe(true);
    expect(mocks.mockRegisterHost).toHaveBeenCalledWith(
      "joe@example.com",
      "Joe",
      "code123",
      "email"
    );
  });

  it("fails when open registration is disabled and inviteCode is empty", async () => {
    mocks.mockIsOpenRegistrationActive.mockResolvedValue(false);

    const result = await registerHostAction("joe@example.com", "Joe", "");
    expect(result.success).toBe(false);
    expect(result.error).toContain("Invite code is required");
    expect(mocks.mockRegisterHost).not.toHaveBeenCalled();
  });

  it("succeeds when open registration is enabled and inviteCode is empty", async () => {
    mocks.mockIsOpenRegistrationActive.mockResolvedValue(true);
    mocks.mockRegisterHost.mockResolvedValue({ success: true, flowId: "flow" });

    const result = await registerHostAction("joe@example.com", "Joe", "");
    expect(result.success).toBe(true);
    expect(mocks.mockRegisterHost).toHaveBeenCalledWith("joe@example.com", "Joe", "", "email");
  });

  describe("getClientIp headers priority", () => {
    beforeEach(() => {
      delete process.env.TRUSTED_IP_HEADER;
    });

    it("uses TRUSTED_IP_HEADER if set", async () => {
      process.env.TRUSTED_IP_HEADER = "x-my-custom-ip";
      mocks.mockHeadersGet.mockImplementation((h: string) => {
        if (h === "x-my-custom-ip") return "9.9.9.9";
        return "127.0.0.1";
      });
      await sendMagicLinkAction("test@example.com");
      expect(mocks.mockRateLimit).toHaveBeenCalledWith(
        authRateKey("ip", "magic-link", "9.9.9.9"),
        20,
        600
      );
    });

    it("skips the per-IP limiter entirely when only spoofable headers are present (SEC-22 + SEC-45)", async () => {
      // Spoofable forwarding headers must NOT be trusted by default. Rather than
      // collapse to a single shared loopback bucket (which self-DoSes all
      // sign-ins), SEC-45 skips the per-IP limiter outright when no
      // TRUSTED_IP_HEADER is set — only the identifier limiter runs.
      mocks.mockHeadersGet.mockImplementation((h: string) => {
        if (h === "cf-connecting-ip") return "8.8.8.8";
        if (h === "x-real-ip") return "7.7.7.7";
        if (h === "x-forwarded-for") return "5.5.5.5, 4.4.4.4";
        return null;
      });
      await sendMagicLinkAction("test@example.com");
      expect(mocks.mockRateLimit).not.toHaveBeenCalledWith(
        authRateKey("ip", "magic-link", "127.0.0.1"),
        20,
        600
      );
      expect(mocks.mockRateLimit).toHaveBeenCalledWith(
        authRateKey("id", "magic-link", "email:test@example.com"),
        5,
        600
      );
    });

    it("uses the LAST hop of a trusted X-Forwarded-For chain (SEC-22)", async () => {
      // With a trusted proxy configured, the real client IP is the entry the
      // proxy appended (last), not the client-controlled first entry.
      process.env.TRUSTED_IP_HEADER = "x-forwarded-for";
      mocks.mockHeadersGet.mockImplementation((h: string) => {
        if (h === "x-forwarded-for") return "5.5.5.5, 4.4.4.4";
        return null;
      });
      await sendMagicLinkAction("test@example.com");
      expect(mocks.mockRateLimit).toHaveBeenCalledWith(
        authRateKey("ip", "magic-link", "4.4.4.4"),
        20,
        600
      );
    });
  });
});

describe("magic-link recipient language", () => {
  beforeEach(() => {
    mocks.mockRecipient.mockResolvedValue({ preferredLocale: null });
    mocks.mockCookieGet.mockReturnValue(undefined);
    mocks.mockCreateLoginChallenge.mockResolvedValue({
      link: "http://localhost:3000/auth/verify?token=language",
      code: "012345",
    });
  });
  it("uses saved recipient preference ahead of requesting browser", async () => {
    mocks.mockRecipient.mockResolvedValue({ preferredLocale: "nl-NL" });
    mocks.mockCookieGet.mockReturnValue({ value: "en-US" });
    await sendMagicLinkAction("known@example.com");
    expect(mocks.mockSendMagicLinkEmail).toHaveBeenCalledWith(
      "known@example.com",
      expect.any(String),
      "nl-NL",
      "012345"
    );
  });
  it("uses browser cookie for an unset recipient without persisting it", async () => {
    mocks.mockCookieGet.mockReturnValue({ value: "nl-NL" });
    await sendMagicLinkAction("known@example.com");
    expect(mocks.mockSendMagicLinkEmail).toHaveBeenCalledWith(
      "known@example.com",
      expect.any(String),
      "nl-NL",
      "012345"
    );
    expect(mocks.mockRecipient).toHaveBeenCalledWith({
      where: { id: "owner" },
      select: { preferredLocale: true },
    });
  });
  it("uses English for corrupt saved preference rather than requesting browser", async () => {
    mocks.mockRecipient.mockResolvedValue({ preferredLocale: "invalid" });
    mocks.mockCookieGet.mockReturnValue({ value: "nl-NL" });
    await sendMagicLinkAction("known@example.com");
    expect(mocks.mockSendMagicLinkEmail).toHaveBeenCalledWith(
      "known@example.com",
      expect.any(String),
      "en-US",
      "012345"
    );
  });
  it("uses the site default without a saved or browser language (#962)", async () => {
    mocks.mockInstallationLocale.mockResolvedValue("es-ES");
    await sendMagicLinkAction("known@example.com");
    expect(mocks.mockSendMagicLinkEmail).toHaveBeenCalledWith(
      "known@example.com",
      expect.any(String),
      "es-ES",
      "012345"
    );
  });
  it("keeps saved and browser languages ahead of the site default (#962)", async () => {
    mocks.mockInstallationLocale.mockResolvedValue("es-ES");
    mocks.mockCookieGet.mockReturnValue({ value: "de-DE" });
    await sendMagicLinkAction("known@example.com");
    expect(mocks.mockSendMagicLinkEmail).toHaveBeenLastCalledWith(
      "known@example.com",
      expect.any(String),
      "de-DE",
      "012345"
    );
    mocks.mockRecipient.mockResolvedValue({ preferredLocale: "nl-NL" });
    await sendMagicLinkAction("known@example.com");
    expect(mocks.mockSendMagicLinkEmail).toHaveBeenLastCalledWith(
      "known@example.com",
      expect.any(String),
      "nl-NL",
      "012345"
    );
  });
  it("uses the site default, not the browser, for a corrupt saved language (#962)", async () => {
    mocks.mockInstallationLocale.mockResolvedValue("de-DE");
    mocks.mockRecipient.mockResolvedValue({ preferredLocale: "invalid" });
    mocks.mockCookieGet.mockReturnValue({ value: "nl-NL" });
    await sendMagicLinkAction("known@example.com");
    expect(mocks.mockSendMagicLinkEmail).toHaveBeenCalledWith(
      "known@example.com",
      expect.any(String),
      "de-DE",
      "012345"
    );
  });
});

it("registration delivers the paired code and link to the normalized email", async () => {
  mocks.mockIsOpenRegistrationActive.mockResolvedValue(true);
  mocks.mockRegisterHost.mockResolvedValue({
    success: true,
    flowId: "flow",
    challenge: {
      record: { userId: "owner", channel: "email", destination: "host@example.com" },
      link: "https://example.test/auth/verify?token=fixture",
      code: "012345",
    },
  });
  mocks.mockRecipient.mockResolvedValue({ preferredLocale: "nl-NL" });
  expect(await registerHostAction(" HOST@example.com ", "Host", "")).toEqual({
    success: true,
    flowId: "flow",
  });
  expect(mocks.mockRegisterHost).toHaveBeenCalledWith("host@example.com", "Host", "", "email");
  expect(mocks.mockSendMagicLinkEmail).toHaveBeenCalledWith(
    "host@example.com",
    "https://example.test/auth/verify?token=fixture",
    "nl-NL",
    "012345"
  );
});

describe("verifySignInCodeAction", () => {
  it("normalizes identifiers and returns success without a destination", async () => {
    mocks.mockVerifySignInCode.mockResolvedValue(true);
    expect(await verifySignInCodeAction(" USER@example.com ", "012345", "a".repeat(48))).toEqual({
      success: true,
    });
    expect(mocks.mockVerifySignInCode).toHaveBeenCalledWith(
      "user@example.com",
      "012345",
      "a".repeat(48)
    );
    expect(mocks.mockRateLimit).toHaveBeenCalledWith(
      authRateKey("id", "signin-code", "email:user@example.com"),
      10,
      600
    );
    expect(mocks.mockRateLimit).toHaveBeenCalledWith(
      authRateKey("ip", "signin-code", "127.0.0.1"),
      20,
      600
    );
  });
  it("rejects invalid formats without attempting verification", async () => {
    expect((await verifySignInCodeAction("user@example.com", "12345")).success).toBe(false);
    expect(mocks.mockVerifySignInCode).not.toHaveBeenCalled();
  });
  it.each([
    ["an oversized identifier", "a".repeat(5000), "012345"],
    ["a non-string identifier", 42 as unknown as string, "012345"],
  ])("rejects %s before keying the rate limiter", async (_label, identifier, code) => {
    const result = await verifySignInCodeAction(identifier, code);
    expect(result).toEqual(await verifySignInCodeAction("user@example.com", "abc"));
    expect(mocks.mockRateLimit).not.toHaveBeenCalled();
    expect(mocks.mockVerifySignInCode).not.toHaveBeenCalled();
  });
  it("rejects throttled attempts without attempting verification", async () => {
    mocks.mockRateLimit.mockResolvedValueOnce({
      success: false,
      reset: new Date(Date.now() + 600000),
    });
    expect(
      (await verifySignInCodeAction("user@example.com", "012345", "a".repeat(48))).success
    ).toBe(false);
    expect(mocks.mockVerifySignInCode).not.toHaveBeenCalled();
  });
});
