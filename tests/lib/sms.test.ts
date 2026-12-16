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
      const { sendMagicLinkSms } = await loadModule();
      await sendMagicLinkSms("+15550001111", "http://magic-link", "en-US", "012345");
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
      const { createSmsNotificationAdapter } = await loadModule();
      const { createTransportContext } = await import("@/lib/notifications/transport");
      const adapter = await createSmsNotificationAdapter();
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
        [{ recipientId: "r-1", destination: "+15550001111", locale: "en-US" }],
        createTransportContext()
      );
      expect(outcomes).toEqual([{ status: "accepted" }]);

      const { url, init, json } = getAppriseRequest();
      expect(url).toBe("http://apprise:8000/notify");
      expect(init.method).toBe("POST");
      expect(json.urls).toContain("+15550001111");
      expect(json.body).toContain("Wine Night");
      expect(json.format).toBe("text");
    });

    it("renders Dutch link-based invitation without inbound YES/NO/MAYBE reply prompts", async () => {
      const { sendEventInviteSms, createSmsNotificationAdapter } = await loadModule();
      const { createTransportContext } = await import("@/lib/notifications/transport");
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

      const adapter = await createSmsNotificationAdapter();
      await adapter.deliver(
        {
          kind: "approval",
          id: "msg-approval-nl",
          options: {
            guestName: "Sanne",
            eventTitle: "Own title",
            eventSlug: "own-title",
            approved: false,
            message: "Host's {custom} text",
          },
        },
        [{ recipientId: "r-1", destination: "+15550001111", locale: "nl-NL" }],
        createTransportContext()
      );
      expect(getAppriseRequest(1).json.body).toContain("is afgewezen");
      expect(getAppriseRequest(1).json.body).toContain("Host's {custom} text");
    });

    it("event_update delivery sends to all numbers and returns accepted outcomes", async () => {
      const { createSmsNotificationAdapter } = await loadModule();
      const { createTransportContext } = await import("@/lib/notifications/transport");
      const adapter = await createSmsNotificationAdapter();
      const outcomes = await adapter.deliver(
        {
          kind: "event_update",
          id: "msg-blast-1",
          eventTitle: "Wine Night",
          eventSlug: "wine-night",
          body: "See you there!",
          hostName: "Bob",
        },
        [
          { recipientId: "r-1", destination: "+15550001111", locale: "en-US" },
          { recipientId: "r-2", destination: "+15550002222", locale: "en-US" },
        ],
        createTransportContext()
      );
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(outcomes).toEqual([{ status: "accepted" }, { status: "accepted" }]);
    });

    it("event_update delivery continues when a recipient fails", async () => {
      const { createSmsNotificationAdapter } = await loadModule();
      const { createTransportContext } = await import("@/lib/notifications/transport");
      mockFetch
        .mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }))
        .mockResolvedValueOnce(successfulAppriseResponse());
      const adapter = await createSmsNotificationAdapter();
      const outcomes = await adapter.deliver(
        {
          kind: "event_update",
          id: "msg-blast-2",
          eventTitle: "Wine Night",
          eventSlug: "wine-night",
          body: "Still happening!",
          hostName: "Bob",
        },
        [
          { recipientId: "r-1", destination: "+15550001111", locale: "en-US" },
          { recipientId: "r-2", destination: "+15550002222", locale: "en-US" },
        ],
        createTransportContext()
      );
      expect(outcomes).toEqual([{ status: "failed", reason: "rejected" }, { status: "accepted" }]);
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

    it("approval delivery sends approved or declined message", async () => {
      const { createSmsNotificationAdapter } = await loadModule();
      const { createTransportContext } = await import("@/lib/notifications/transport");
      const adapter = await createSmsNotificationAdapter();
      await adapter.deliver(
        {
          kind: "approval",
          id: "msg-approval-1",
          options: {
            guestName: "Alice",
            eventTitle: "Wine Night",
            eventSlug: "wine-night",
            approved: true,
            message: "Welcome!",
          },
        },
        [{ recipientId: "r-1", destination: "+15551112222", locale: "en-US" }],
        createTransportContext()
      );
      expect(getAppriseRequest().json.urls).toContain("+15551112222");
      expect(getAppriseRequest().json.body).toContain("approved");

      await adapter.deliver(
        {
          kind: "approval",
          id: "msg-approval-2",
          options: {
            guestName: "Alice",
            eventTitle: "Wine Night",
            eventSlug: "wine-night",
            approved: false,
          },
        },
        [{ recipientId: "r-1", destination: "+15551112222", locale: "en-US" }],
        createTransportContext()
      );
      expect(getAppriseRequest(1).json.urls).toContain("+15551112222");
      expect(getAppriseRequest(1).json.body).toContain("declined");
    });
  });
});
