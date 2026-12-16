// #995: recipient fan-out, proof confusion and ambiguous provider failures must fail closed.
import "@/tests/helpers/english-request-locale";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { changePush } from "@/lib/notifications/push";
import type { ProviderKey } from "@/lib/apprise/personal-providers";
import { createEmailNotificationAdapter } from "@/lib/email";
import {
  gatewayConfig,
  sealGateway,
  sendGateway,
  validateGateway,
  gatewayRequest,
} from "@/lib/apprise/gateways";
import { maskPII } from "@/lib/logger";
import { createTransportContext } from "@/lib/notifications/transport";
import { rsvpRouteStates } from "@/lib/notifications/resolve";
import { resolveTelegramBotConfig } from "@/lib/apprise/telegram";
import { encryptConfig } from "@/lib/crypto";
import en from "@/messages/en-US.json";
import de from "@/messages/de-DE.json";
import es from "@/messages/es-ES.json";
import nl from "@/messages/nl-NL.json";
const m = vi.hoisted(() => ({
  limit: vi.fn(),
  config: {} as Record<string, string>,
  fetch: vi.fn(),
  smtp: vi.fn(),
}));
vi.mock("@/lib/clientIp", () => ({ isTrustedIpConfigured: () => false }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: m.limit }));
vi.mock("@/lib/config", () => ({
  getSystemConfigMap: async () => m.config,
  getFreshSystemConfigMap: async () => m.config,
  isChannelEnabled: async () => true,
}));
vi.mock("@/lib/delivery-diagnostics", () => ({
  startDeliveryDiagnostic: () => vi.fn(),
  startEmailDiagnostic: () => vi.fn(),
}));
vi.mock("@/lib/email-settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email-settings")>()),
  getEmailTemplateSettings: vi.fn().mockResolvedValue({}),
}));
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail: m.smtp, close: vi.fn() }) },
}));
const server = "http://apprise:8000";
const base = "mailtos://sender:pass@smtp.example.org:587?mode=starttls";
const target = { recipientId: "rsvp", locale: "en-US" as const, destination: "guest@example.org" };
const message = {
  kind: "event_update" as const,
  id: "event",
  eventSlug: "garden",
  eventTitle: "Party",
  body: "Bring snacks",
  hostName: "Host",
  replyTo: "host@example.org",
};
beforeEach(() => {
  vi.stubEnv("ENCRYPTION_KEY", randomBytes(32).toString("hex"));
  vi.stubEnv("APPRISE_API_URL", server);
  vi.stubEnv("EMAIL_PROVIDER", "apprise");
  vi.stubEnv("APPRISE_EMAIL_URL", base);
  vi.stubEnv("APPRISE_SMS_URL", "msgbird://" + "a".repeat(25) + "/+15551234567");
  vi.stubGlobal("fetch", m.fetch);
  m.fetch.mockReset();
  m.smtp.mockReset().mockResolvedValue({ accepted: [target.destination], rejected: [] });
  m.config = { email_from: "owner@example.org", smtp_host: "smtp.example.org" };
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it("binds encrypted values and environment bootstrap to the selected server and channel", async () => {
  expect((await gatewayConfig("email", {}))?.raw === base).toBe(true);
  expect((await gatewayConfig("sms", {}))?.raw.startsWith("msgbird:")).toBe(true);
  const override = "mailtos://custom:pass@smtp.example.org:587?mode=starttls";
  const stored = sealGateway("email", override, server);
  expect(stored.startsWith("v2:")).toBe(true);
  expect((await gatewayConfig("email", { apprise_email_url: stored }))?.raw === override).toBe(
    true
  );
  const moved = { apprise_api_url: "https://other.example", apprise_email_url: stored };
  expect(await gatewayConfig("email", moved)).toBeNull();
  expect(await gatewayConfig("sms", moved)).toBeNull();
  expect(await gatewayConfig("sms", { apprise_sms_url: stored })).toBeNull();
  expect(
    (
      await resolveTelegramBotConfig({
        ...moved,
        telegram_server: server,
        telegram_bot_username: "bot",
        telegram_bot_id: "12345678",
        telegram_bot_token: encryptConfig("12345678:" + "a".repeat(35)),
      })
    ).status
  ).toBe("invalid");
});
it("refuses extra targets, malformed credentials and unsafe URLs", () => {
  for (const suffix of ["/+15551234568", "?to=other", ",sms://other", "#extra", "%2fmore"])
    expect(validateGateway("signal", "signals://signal.example/+15551234567" + suffix)).toBe(false);
  expect(validateGateway("signal", "signal://outside.example/+15551234567")).toBe(false);
  expect(validateGateway("email", base + "&cc=other@example.org")).toBe(false);
  expect(validateGateway("email", "mailtos://sender:%ff@smtp.example.org:587?mode=starttls")).toBe(
    false
  );
  expect(() =>
    gatewayRequest("email", base, "guest@example.org,other@example.org", "", {
      subject: "Test",
      from: "site@example.org",
      html: "hi",
    })
  ).toThrow();
});
it("renders a real React Email message independently for each approved recipient", async () => {
  const adapter = await createEmailNotificationAdapter();
  expect(adapter.available).toBe(true);
  m.fetch.mockImplementation(async () => Response.json({ error: null, details: [] }));
  const results = await adapter.deliver(
    message,
    [target, { ...target, destination: "second@example.org" }],
    createTransportContext()
  );
  expect(results.map((r) => r.status)).toEqual(["accepted", "accepted"]);
  const payloads = m.fetch.mock.calls.map((c) => JSON.parse(c[1].body));
  for (const [i, p] of payloads.entries()) {
    expect(p.urls.includes("reply=host%40example.org")).toBe(true);
    expect(p.urls.includes(i === 0 ? "second%40" : "guest%40")).toBe(false);
    expect(p.title).toContain("Party");
    expect(p.format).toBe("html");
    expect(p.body).toContain("Bring snacks");
    expect(p.body).toContain("<html");
  }
  expect(m.smtp).not.toHaveBeenCalled();
});
it.each([401, 403, 424, 500, 200])(
  "handles status %i without duplicating uncertain messages",
  async (status) => {
    m.fetch.mockResolvedValue(new Response("unconfirmed", { status }));
    const result = await (
      await createEmailNotificationAdapter()
    ).deliver(message, [target], createTransportContext());
    const definitive = [401, 403].includes(status);
    expect(m.smtp).toHaveBeenCalledTimes(Number(definitive));
    expect(result[0].status).toBe(definitive ? "accepted" : "uncertain");
  }
);
it.each(["optout", "disabled", "before queue"])(
  "checks %s before SMTP fallback",
  async (reason) => {
    const authorize = vi
      .fn()
      .mockResolvedValueOnce(reason !== "before queue")
      .mockResolvedValue(reason !== "optout");
    m.fetch.mockImplementation(async () => {
      if (reason === "disabled") m.config.email_enabled = "false";
      return new Response(null, { status: 403 });
    });
    const result = await (
      await createEmailNotificationAdapter()
    ).deliver(message, [{ ...target, authorize }], createTransportContext());
    expect(result[0].status).toBe("skipped");
    expect(m.smtp).not.toHaveBeenCalled();
    expect(m.fetch).toHaveBeenCalledTimes(Number(reason !== "before queue"));
  }
);
it("accepts only the localized next step for a WhatsApp administrator test", async () => {
  m.config.apprise_whatsapp_url = sealGateway(
    "whatsapp",
    "whatsapp://" + "a".repeat(100) + "@123456789012345",
    server
  );
  m.fetch.mockResolvedValue(Response.json({ error: null, details: [] }));
  const input = {
    channel: "whatsapp" as const,
    body: "editToken=private 12345678",
    context: createTransportContext(),
    to: "+15551234567",
  };
  expect((await sendGateway({ ...input, category: "event" })).status).toBe("skipped");
  await sendGateway({ ...input, category: "admin_test" });
  expect(m.fetch).toHaveBeenCalledOnce();
  expect(JSON.parse(m.fetch.mock.calls[0][1].body).body).toBe(en.Ui.Notifications.testNotice);
  for (const c of [en, de, es, nl]) {
    expect(c.Ui.Notifications.testNotice).toMatch(
      /Notifications|Benachrichtigungen|Notificaciones|Meldingen/
    );
    expect(c.Ui.Notifications.testNotice).not.toMatch(
      /token=|editToken|magic|\d{6,}|https?:|\/e\/|\/auth\//i
    );
  }
});
it("does not promote a matching phone or a profile-only Signal connection into an event binding", () => {
  const destination = "+15551234567";
  const row = {
    id: "rsvp",
    userId: "user",
    user: null,
    contacts: [{ channel: "signal", destination }],
  };
  for (const channel of ["signal", "sms", "whatsapp"])
    expect(rsvpRouteStates(row, [], [{ userId: "user", channel, destination }]).signal.state).toBe(
      "paused"
    );
});
it("masks nested gateway and provider fields", () => {
  for (const key of [
    "apprise_signal_url",
    "apprise_sms_url",
    "apprise_whatsapp_url",
    "apprise_email_url",
    "destination",
    "topic",
    "tokenC",
    "chatId",
    "deviceId",
    "webhookId",
  ])
    expect(
      JSON.stringify(maskPII({ nested: [{ [key]: "sensitive-value" }] })).includes(
        "sensitive-value"
      )
    ).toBe(false);
});
// #995 CodeQL 13: the full provider URL made the recipient budget depend on rotating secrets.
it("keeps a private recipient budget across credential changes, independent of the owner", async () => {
  m.limit.mockImplementation(async (key: string) => ({ success: !key.startsWith("push:target:") }));
  async function key(provider: ProviderKey, fields: Record<string, string>, owner = "host") {
    m.limit.mockClear();
    await expect(
      changePush(owner, { action: "begin", provider, fields, label: "Phone" }, "en-US")
    ).rejects.toThrow("rateLimited");
    expect(m.limit).toHaveBeenCalledTimes(2);
    const [target, count, seconds] = m.limit.mock.calls[1];
    expect([count, seconds]).toEqual([5, 3600]);
    expect(/^push:target:[a-f0-9]{64}$/.test(target)).toBe(true);
    return target;
  }
  const push = { userKey: "u".repeat(30), device: "phone", apiToken: "a".repeat(30) };
  const first = await key("pushover", push);
  expect(await key("pushover", { ...push, apiToken: "b".repeat(30) }, "other")).toBe(first);
  expect(await key("pushover", { ...push, device: "tablet" })).not.toBe(first);
  const topic = await key("ntfy", { topic: "private-topic" });
  expect(await key("ntfys", { url: "ntfys://tk_abcdefgh@NTFY.SH:443/private-topic" })).toBe(topic);
  expect(await key("ntfys", { url: "ntfys://other.example/private-topic" })).not.toBe(topic);
  const bark = await key("barks", { url: "barks://local.example/device-a" });
  expect(await key("barks", { url: "barks://local.example/device-b" })).not.toBe(bark);
});
