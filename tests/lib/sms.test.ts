import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockFetch = vi.fn();

const mockFindMany = vi.fn();
vi.mock("@/lib/db", () => ({
  db: {
    systemConfig: {
      findMany: () => mockFindMany(),
    },
  },
}));

const loadModule = () => import("@/lib/sms");

function successfulAppriseResponse() {
  return new Response(JSON.stringify({ error: null, details: [] }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function getAppriseRequest(index = 0) {
  const [url, init] = mockFetch.mock.calls[index] as [string, RequestInit];
  const json = JSON.parse(String(init.body)) as { urls: string; body: string; format: string };
  return { url, init, json };
}

describe("lib/sms.ts", () => {
  beforeEach(() => {
    vi.resetModules();
    mockFetch.mockReset();
    mockFetch.mockImplementation(() => Promise.resolve(successfulAppriseResponse()));
    vi.stubGlobal("fetch", mockFetch);
    mockFindMany.mockResolvedValue([{ key: "sms_enabled", value: "true" }]);
    delete process.env.SMS_PROVIDER;
    delete process.env.APPRISE_API_URL;
    delete process.env.APPRISE_SMS_URL;
    delete process.env.TWILIO_ACCOUNT_SID;
    delete process.env.TWILIO_AUTH_TOKEN;
    delete process.env.TWILIO_PHONE_NUMBER;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("console fallback (no SMS gateway configured)", () => {
    it("logs to console when SMS gateway env vars are unset", async () => {
      const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      const { sendRsvpConfirmationSms } = await loadModule();
      await sendRsvpConfirmationSms("+15550001111", {
        locale: "en-US",
        guestName: "Alice",
        eventTitle: "Wine Night",
        eventSlug: "wine-night",
        status: "GOING",
        editToken: "tok123",
      });
      expect(consoleSpy).toHaveBeenCalledWith(
        "[sms:dev]",
        expect.objectContaining({ to: "+15550001111" })
      );
      expect(mockFetch).not.toHaveBeenCalled();
      consoleSpy.mockRestore();
    });

    it("blocks delivery when only retired Twilio credentials are configured", async () => {
      process.env.TWILIO_ACCOUNT_SID = "ACtest";
      process.env.TWILIO_AUTH_TOKEN = "authtest";
      process.env.TWILIO_PHONE_NUMBER = "+15559999999";
      const { sendMagicLinkSms } = await loadModule();
      await expect(sendMagicLinkSms("+15550001111", "http://magic-link", "en-US")).rejects.toThrow(
        "SMS transport retired"
      );
      expect(mockFetch).not.toHaveBeenCalled();
    });
  });

  describe("Apprise SMS gateway (credentials set)", () => {
    beforeEach(() => {
      process.env.SMS_PROVIDER = "apprise";
      process.env.APPRISE_API_URL = "http://apprise:8000";
      process.env.APPRISE_SMS_URL = "msgbird://aaaaaaaaaaaaaaaaaaaaaaaaa/+15559999999";
    });

    afterEach(() => {
      delete process.env.SMS_PROVIDER;
      delete process.env.APPRISE_API_URL;
      delete process.env.APPRISE_SMS_URL;
    });

    it("posts the expected JSON payload to the Apprise notify endpoint", async () => {
      const { sendRsvpConfirmationSms } = await loadModule();
      await sendRsvpConfirmationSms("+15550001111", {
        locale: "en-US",
        guestName: "Alice",
        eventTitle: "Wine Night",
        eventSlug: "wine-night",
        status: "GOING",
        editToken: "tok123",
      });

      const { url, init, json } = getAppriseRequest();
      expect(url).toBe("http://apprise:8000/notify");
      expect(init.method).toBe("POST");
      expect(json.urls).toContain("+15550001111");
      expect(json.body).toContain("Wine Night");
      expect(json.format).toBe("text");
    });

    it("renders Dutch link-based invitation without inbound YES/NO/MAYBE reply prompts", async () => {
      const { sendEventInviteSms, sendApprovalSms } = await loadModule();
      await sendEventInviteSms("+15550001111", {
        locale: "nl-NL",
        hostName: "O'Brien",
        eventTitle: "Own title {name}",
        rsvpBaseUrl: "https://example.com/rsvp?token=one",
        maybeEnabled: true,
      });
      const body = getAppriseRequest().json.body;
      expect(body).toContain("O'Brien nodigt je uit");
      expect(body).toContain("Own title {name}");
      expect(body).toContain("https://example.com/rsvp?token=one");
      for (const replyKeyword of ["YES", "NO", "MAYBE"]) expect(body).not.toContain(replyKeyword);

      await sendApprovalSms("+15550001111", {
        locale: "nl-NL",
        eventTitle: "Own title",
        approved: false,
        message: "Host's {custom} text",
      });
      expect(getAppriseRequest(1).json.body).toContain("is afgewezen");
      expect(getAppriseRequest(1).json.body).toContain("Host's {custom} text");
    });

    it("sendSmsBlast sends to all numbers and returns count", async () => {
      const { sendSmsBlast } = await loadModule();
      const count = await sendSmsBlast(["+15550001111", "+15550002222"], {
        locale: "en-US",
        eventTitle: "Wine Night",
        eventSlug: "wine-night",
        message: "See you there!",
        hostName: "Bob",
      });
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(count).toBe(2);
    });

    it("sendSmsBlast continues when a recipient fails", async () => {
      const { sendSmsBlast } = await loadModule();
      mockFetch
        .mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }))
        .mockResolvedValueOnce(successfulAppriseResponse());
      const count = await sendSmsBlast(["+15550001111", "+15550002222"], {
        locale: "en-US",
        eventTitle: "Wine Night",
        eventSlug: "wine-night",
        message: "Still happening!",
        hostName: "Bob",
      });
      expect(count).toBe(2);
    });

    it("sendSavedEffectiveSmsTestNoFallback succeeds only on accepted Apprise response", async () => {
      const { sendSavedEffectiveSmsTestNoFallback } = await loadModule();
      const { sealGateway } = await import("@/lib/apprise/gateways");
      const sealedSmsGateway = sealGateway(
        "sms",
        "msgbird://aaaaaaaaaaaaaaaaaaaaaaaaa/+15559999999",
        "http://apprise:8000"
      );
      const okRes = await sendSavedEffectiveSmsTestNoFallback("+15551112222", {
        sms_provider: "apprise",
        apprise_api_url: "http://apprise:8000",
        apprise_sms_url: sealedSmsGateway,
      });
      expect(okRes).toEqual({ success: true });
      const { json } = getAppriseRequest();
      expect(json.urls).toContain("+15551112222");
      expect(json.body).toContain("RSVP to Me");

      mockFetch.mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }));
      const failRes = await sendSavedEffectiveSmsTestNoFallback("+15551112222", {
        sms_provider: "apprise",
        apprise_api_url: "http://apprise:8000",
        apprise_sms_url: sealedSmsGateway,
      });
      expect(failRes).toEqual({ success: false });

      delete process.env.SMS_PROVIDER;
      delete process.env.APPRISE_API_URL;
      delete process.env.APPRISE_SMS_URL;
      const unconfigured = await sendSavedEffectiveSmsTestNoFallback("+15551112222", {});
      expect(unconfigured).toEqual({ success: false });
    });

    it("sendMagicLinkSms sends correct body", async () => {
      const { sendMagicLinkSms } = await loadModule();
      await sendMagicLinkSms("+15551112222", "http://magic-link", "en-US", "012345");
      const { json } = getAppriseRequest();
      expect(json.urls).toContain("+15551112222");
      expect(json.body).toContain("http://magic-link");
      expect(json.body).toContain("012345");
      expect(json.body).toContain("15 minutes");
    });

    it("sendApprovalSms sends approved or declined message", async () => {
      const { sendApprovalSms } = await loadModule();
      await sendApprovalSms("+15551112222", {
        locale: "en-US",
        eventTitle: "Wine Night",
        approved: true,
        message: "Welcome!",
      });
      expect(getAppriseRequest().json.urls).toContain("+15551112222");
      expect(getAppriseRequest().json.body).toContain("approved");

      await sendApprovalSms("+15551112222", {
        locale: "en-US",
        eventTitle: "Wine Night",
        approved: false,
      });
      expect(getAppriseRequest(1).json.urls).toContain("+15551112222");
      expect(getAppriseRequest(1).json.body).toContain("declined");
    });
  });
});
