// A retained enabled flag bypassed transport selection and let silent skips count as sent.
import { afterEach, expect, it, vi } from "vitest";
import { getChannelConfig } from "@/lib/config";
import { sendEventInviteSms } from "@/lib/sms";
const rows = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({ db: { systemConfig: { findMany: rows } } }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
it.each(["retired", "disabled", "missingApi", "missingGateway", "accepted"])(
  "checks operational SMS for %s",
  async (mode) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SMS_PROVIDER", mode === "retired" ? "twilio" : "apprise");
    vi.stubEnv("APPRISE_API_URL", mode === "missingApi" ? "" : "http://apprise:8000");
    vi.stubEnv(
      "APPRISE_SMS_URL",
      mode === "missingGateway" ? "" : "msgbird://aaaaaaaaaaaaaaaaaaaaaaaaa/+15559999999"
    );
    rows.mockResolvedValue([{ key: "sms_enabled", value: mode === "disabled" ? "false" : "true" }]);
    const submit = vi.fn().mockResolvedValue(Response.json({ error: null, details: [] }));
    vi.stubGlobal("fetch", submit);
    expect((await getChannelConfig()).sms).toBe(mode === "accepted");
    const invitation = sendEventInviteSms("+15551234567", {
      locale: "en-US",
      hostName: "Host",
      eventTitle: "Dinner",
      rsvpBaseUrl: "https://example.org",
    });
    if (mode === "accepted") await expect(invitation).resolves.toBeUndefined();
    else await expect(invitation).rejects.toThrow();
    expect(submit).toHaveBeenCalledTimes(mode === "accepted" ? 1 : 0);
  }
);
