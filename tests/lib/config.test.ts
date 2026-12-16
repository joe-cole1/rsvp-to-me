import { sealGateway } from "@/lib/apprise/gateways";
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindMany = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db", () => ({
  db: {
    systemConfig: {
      findMany: mockFindMany,
    },
  },
}));

// React.cache passes through in test environment (no request deduplication needed)
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, cache: (fn: unknown) => fn };
});

const loadModule = () => import("@/lib/config");

describe("lib/config.ts", () => {
  beforeEach(() => {
    vi.resetModules();
    mockFindMany.mockClear();
  });

  describe("getChannelConfig", () => {
    it("defaults email to true and sms to false when no DB rows exist", async () => {
      mockFindMany.mockResolvedValue([]);
      const { getChannelConfig } = await loadModule();
      const config = await getChannelConfig();
      expect(config).toEqual({ email: true, sms: false });
    });

    it("keeps sms false when only legacy twilio_account_sid is present in DB", async () => {
      mockFindMany.mockResolvedValue([{ key: "twilio_account_sid", value: "ACtest" }]);
      const { getChannelConfig } = await loadModule();
      const config = await getChannelConfig();
      expect(config).toEqual({ email: true, sms: false });
    });

    it("keeps sms false when only TWILIO_ACCOUNT_SID env var is set", async () => {
      process.env.TWILIO_ACCOUNT_SID = "ACfromenv";
      mockFindMany.mockResolvedValue([]);
      const { getChannelConfig } = await loadModule();
      const config = await getChannelConfig();
      expect(config).toEqual({ email: true, sms: false });
      delete process.env.TWILIO_ACCOUNT_SID;
    });

    it("auto-enables sms when apprise SMS gateway is configured without explicit sms_enabled", async () => {
      mockFindMany.mockResolvedValue([
        { key: "apprise_api_url", value: "http://apprise:8000" },
        {
          key: "apprise_sms_url",
          value: sealGateway(
            "sms",
            "msgbird://aaaaaaaaaaaaaaaaaaaaaaaaa/+15551234567",
            "http://apprise:8000"
          ),
        },
      ]);
      const { getChannelConfig } = await loadModule();
      const config = await getChannelConfig();
      expect(config).toEqual({ email: true, sms: true });
    });

    it("respects explicit sms_enabled=false even when apprise SMS is configured", async () => {
      mockFindMany.mockResolvedValue([
        { key: "apprise_api_url", value: "http://apprise:8000" },
        {
          key: "apprise_sms_url",
          value: sealGateway(
            "sms",
            "msgbird://aaaaaaaaaaaaaaaaaaaaaaaaa/+15551234567",
            "http://apprise:8000"
          ),
        },
        { key: "sms_enabled", value: "false" },
      ]);
      const { getChannelConfig } = await loadModule();
      const config = await getChannelConfig();
      expect(config).toEqual({ email: true, sms: false });
    });

    it("respects explicit sms_enabled=true when apprise SMS credentials are present alongside SMS_PROVIDER=apprise", async () => {
      mockFindMany.mockResolvedValue([
        { key: "sms_provider", value: "apprise" },
        { key: "apprise_api_url", value: "http://apprise:8000" },
        {
          key: "apprise_sms_url",
          value: sealGateway(
            "sms",
            "msgbird://aaaaaaaaaaaaaaaaaaaaaaaaa/+15551234567",
            "http://apprise:8000"
          ),
        },
        { key: "sms_enabled", value: "true" },
      ]);
      const { getChannelConfig } = await loadModule();
      const config = await getChannelConfig();
      expect(config.sms).toBe(true);
    });

    it("respects email_enabled=false", async () => {
      mockFindMany.mockResolvedValue([{ key: "email_enabled", value: "false" }]);
      const { getChannelConfig } = await loadModule();
      const config = await getChannelConfig();
      expect(config.email).toBe(false);
    });

    it("allows both channels disabled simultaneously", async () => {
      mockFindMany.mockResolvedValue([
        { key: "email_enabled", value: "false" },
        { key: "sms_enabled", value: "false" },
      ]);
      const { getChannelConfig } = await loadModule();
      const config = await getChannelConfig();
      expect(config).toEqual({ email: false, sms: false });
    });
  });

  describe("isChannelEnabled", () => {
    it("returns true for email when email_enabled is not set", async () => {
      mockFindMany.mockResolvedValue([]);
      const { isChannelEnabled } = await loadModule();
      expect(await isChannelEnabled("email")).toBe(true);
    });

    it("returns false for email when email_enabled=false", async () => {
      mockFindMany.mockResolvedValue([{ key: "email_enabled", value: "false" }]);
      const { isChannelEnabled } = await loadModule();
      expect(await isChannelEnabled("email")).toBe(false);
    });

    it("returns false for sms when no twilio and no explicit override", async () => {
      mockFindMany.mockResolvedValue([]);
      const { isChannelEnabled } = await loadModule();
      expect(await isChannelEnabled("sms")).toBe(false);
    });

    it("returns false for sms when only retired twilio_account_sid is present and true for apprise SMS", async () => {
      mockFindMany.mockResolvedValue([{ key: "twilio_account_sid", value: "ACtest" }]);
      const { isChannelEnabled } = await loadModule();
      expect(await isChannelEnabled("sms")).toBe(false);

      vi.resetModules();
      mockFindMany.mockResolvedValue([
        { key: "apprise_api_url", value: "http://apprise:8000" },
        {
          key: "apprise_sms_url",
          value: sealGateway(
            "sms",
            "msgbird://aaaaaaaaaaaaaaaaaaaaaaaaa/+15551234567",
            "http://apprise:8000"
          ),
        },
      ]);
      const fresh = await loadModule();
      expect(await fresh.isChannelEnabled("sms")).toBe(true);
    });
  });
});
