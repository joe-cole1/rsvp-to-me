// #1018 root cause: prior to Phase 5C, personal Apprise endpoints were limited to host/admin
// organizer alerts without registry-driven shared-vs-private redaction.
import "@/tests/helpers/english-request-locale";
import { describe, expect, it } from "vitest";
import { allowedProviders } from "@/lib/apprise/personal-providers";
import { renderPersonalAppriseBody } from "@/lib/notifications/personal-apprise-body";
import { assertSharedPayloadSafe } from "@/lib/notifications/channels";
import type {
  ApprovalMessage,
  ConfirmationMessage,
  EventUpdateMessage,
  HostAlertMessage,
} from "@/lib/notifications/types";

const publicEvent = {
  id: "evt-pub",
  title: "Garden Brunch",
  slug: "garden-brunch",
  visibility: "PUBLIC" as const,
  passwordHash: null,
  status: "PUBLISHED" as const,
  rsvpEnabled: true,
  startAt: new Date("2099-05-01T12:00:00Z"),
  hostAlertsEnabled: true,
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
});
