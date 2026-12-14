// #1018 root cause: prior to Phase 5C, personal Apprise endpoints were limited to host/admin
// organizer alerts without registry-driven shared-vs-private redaction or WhatsApp Meta template routing.
import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { encryptConfig } from "@/lib/crypto";
import { allowedProviders } from "@/lib/apprise/personal-providers";
import { renderPersonalAppriseBody } from "@/lib/notifications/push";
import {
  LOGIN_SERVICES,
  VERIFIABLE_CHANNELS,
  assertSharedPayloadSafe,
  isLoginService,
  isVerifiableChannel,
} from "@/lib/notifications/channels";
import { buildWhatsAppTemplateUrl, sendWhatsAppTemplate } from "@/lib/apprise/whatsapp";
import { createTransportContext } from "@/lib/notifications/transport";
import type {
  ApprovalMessage,
  ConfirmationMessage,
  EventUpdateMessage,
  HostAlertMessage,
} from "@/lib/notifications/types";

const m = vi.hoisted(() => ({
  config: {} as Record<string, string>,
  send: vi.fn(),
}));

vi.mock("@/lib/config", () => ({
  getFreshSystemConfigMap: async () => m.config,
  getSystemConfigMap: async () => m.config,
}));
vi.mock("@/lib/apprise/client", () => ({
  sendAppriseNotificationWithSignal: m.send,
}));

const publicEvent = {
  id: "evt-pub",
  title: "Garden Brunch",
  slug: "garden-brunch",
  visibility: "PUBLIC" as const,
  passwordHash: null,
  status: "PUBLISHED" as const,
  rsvpEnabled: true,
  startAt: new Date("2099-05-01T12:00:00Z"),
  hostAlertEmail: true,
  hostAlertSms: false,
};

const messages: (ConfirmationMessage | ApprovalMessage | EventUpdateMessage | HostAlertMessage)[] =
  [
    {
      kind: "confirmation",
      id: "conf-1",
      options: {
        eventTitle: "Garden Brunch",
        eventSlug: "garden-brunch",
        guestName: "Ada Lovelace",
        status: "GOING",
        startAt: new Date("2099-05-01T12:00:00Z"),
        editToken: "edit_tok_secret_99",
      },
    },
    {
      kind: "approval",
      id: "appr-1",
      options: {
        eventTitle: "Garden Brunch",
        eventSlug: "garden-brunch",
        guestName: "Ada Lovelace",
        approved: true,
        message: "Bring a friend — door code 4242",
      },
    },
    {
      kind: "event_update",
      id: "upd-1",
      operation: "updates",
      eventId: "evt-pub",
      eventSlug: "garden-brunch",
      eventTitle: "Garden Brunch",
      body: "Secret gate code is 8899",
      hostName: "Host",
    },
    {
      kind: "event_update",
      id: "rem-1",
      operation: "reminders",
      eventId: "evt-pub",
      eventSlug: "garden-brunch",
      eventTitle: "Garden Brunch",
      body: "Starts tomorrow — keypad 1122",
      hostName: "Host",
    },
    {
      kind: "host_alert",
      id: "ha-1",
      options: {
        guestName: "Ada Lovelace",
        status: "GOING",
        plusOneCount: 1,
        note: "Allergic to peanuts",
        eventTitle: "Garden Brunch",
        eventSlug: "garden-brunch",
        goingCount: 4,
        maybeCount: 1,
        noCount: 0,
      },
    },
  ];

describe("#1018 Phase 5C unit regressions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.config = {
      apprise_api_url: "http://apprise:8000",
      apprise_whatsapp_url: encryptConfig(
        JSON.stringify({
          server: "http://apprise:8000",
          channel: "whatsapp",
          raw: "whatsapp://EAA1234567890abcdefghij@123456789012345",
        })
      ),
      whatsapp_enabled: "true",
      whatsapp_template_updates: "rsvp_update",
      whatsapp_template_test: "",
    };
  });

  it("opens reviewed fixed-origin providers to GUEST while blocking custom origins", () => {
    const enabled = {
      push_discord: "true",
      push_pushover: "true",
      push_ntfy: "true",
      push_slack: "true",
      push_pushbullet: "true",
      push_telegram: "true",
      push_barks: "true",
      push_ntfys: "true",
    };
    expect(allowedProviders(enabled, "GUEST")).toEqual([
      "discord",
      "pushover",
      "ntfy",
      "slack",
      "pushbullet",
      "telegram",
    ]);
    expect(allowedProviders(enabled, "ADMIN")).toContain("barks");
    expect(allowedProviders(enabled, "ADMIN")).toContain("ntfys");
  });

  it("strips private secrets, guest info, and non-public titles for shared tier across every category", async () => {
    for (const privacyCase of [
      { ...publicEvent, label: "public" },
      { ...publicEvent, visibility: "UNLISTED" as const, label: "unlisted" },
      { ...publicEvent, visibility: "PRIVATE" as const, label: "private" },
      { ...publicEvent, passwordHash: "$2b$10$hash", label: "password-protected" },
    ]) {
      const publicTitleExpected =
        privacyCase.visibility !== "PRIVATE" && privacyCase.passwordHash === null;
      for (const message of messages) {
        const shared = await renderPersonalAppriseBody(message, "en-US", "shared", privacyCase);
        expect(shared).not.toBeNull();
        const body = shared!.body;
        expect(body).toContain("/dashboard");
        expect(body).not.toContain("garden-brunch");
        expect(body).not.toContain("Ada Lovelace");
        expect(body).not.toContain("edit_tok_secret_99");
        expect(body).not.toContain("Allergic to peanuts");
        expect(body).not.toContain("Secret gate code");
        expect(body).not.toContain("door code 4242");
        expect(body).not.toContain("keypad 1122");
        expect(body.includes("Garden Brunch")).toBe(publicTitleExpected);

        const priv = await renderPersonalAppriseBody(message, "en-US", "private", privacyCase);
        expect(priv).not.toBeNull();
        if (message.kind === "confirmation") {
          expect(priv!.body).toContain("edit_tok_secret_99");
        } else if (message.kind === "host_alert") {
          expect(priv!.body).toContain("Ada Lovelace");
          expect(priv!.body).toContain("Allergic to peanuts");
        }
      }
    }

    expect(
      assertSharedPayloadSafe("Open https://example.test/e/secret/notifications?token=xyz", {
        isPublicTitle: true,
      })
    ).toEqual({ ok: false, violation: "private_url_or_token" });
  });

  it("isolates WhatsApp from proof/login, skips blank or disabled templates, and percent-encodes spaces", async () => {
    expect(VERIFIABLE_CHANNELS).not.toContain("whatsapp");
    expect(isVerifiableChannel("whatsapp")).toBe(false);
    expect(isLoginService("whatsapp")).toBe(false);
    expect(Object.keys(LOGIN_SERVICES)).not.toContain("whatsapp");

    const skippedBlank = await sendWhatsAppTemplate({
      operation: "confirmation",
      to: "+15551234567",
      locale: "en-US",
      params: ["Ada", "Garden Brunch", "Hint"],
      summaryBody: "Summary",
      category: "event",
      context: createTransportContext(),
    });
    expect(skippedBlank).toEqual({ status: "skipped", reason: "unavailable" });
    expect(m.send).not.toHaveBeenCalled();

    m.config.whatsapp_enabled = "false";
    const skippedDisabled = await sendWhatsAppTemplate({
      operation: "updates",
      to: "+15551234567",
      locale: "en-US",
      params: ["Garden Brunch", "Update", "Hint"],
      summaryBody: "Summary",
      category: "event",
      context: createTransportContext(),
    });
    expect(skippedDisabled).toEqual({ status: "skipped", reason: "unavailable" });

    // Admin test bypasses whatsapp_enabled and defaults blank template to hello_world.
    m.send.mockResolvedValueOnce({ status: "accepted" });
    const adminTest = await sendWhatsAppTemplate({
      operation: "test",
      to: "+15551234567",
      locale: "en-US",
      params: [],
      summaryBody: "Test",
      category: "admin_test",
      context: createTransportContext(),
    });
    expect(adminTest).toEqual({ status: "accepted" });

    const built = buildWhatsAppTemplateUrl({
      gatewayRaw: "whatsapp://EAA1234567890abcdefghij@123456789012345",
      to: "+15551234567",
      templateName: "rsvp_update",
      language: "en_US",
      params: ["Garden Brunch"],
    });
    expect(built).toContain("Garden%20Brunch");
    expect(built).not.toContain("+Garden");
    expect(built.split("?")[1]).not.toContain("+");
  });
});
