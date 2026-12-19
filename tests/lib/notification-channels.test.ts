import { describe, expect, it } from "vitest";
import {
  APPRISE_TIER_PAYLOAD_FIELDS,
  CHANNEL_REGISTRY,
  CHANNELS,
  LOGIN_SERVICES,
  NOTIFICATION_OPERATIONS,
  VERIFIABLE_CHANNELS,
  assertSharedPayloadSafe,
  channelPermitsPayloadField,
  channelSupportsKind,
  channelSupportsOperation,
  getChannelDescriptor,
  getRecipientTier,
  isLoginService,
  isRegisteredChannel,
  isVerifiableChannel,
  maskDestination,
  normalizeDestination,
  projectAppriseTierPayload,
  projectPayloadFields,
} from "@/lib/notifications/channels";
import * as preferences from "@/lib/notifications/preferences";

describe("notification channel registry", () => {
  it("keeps CHANNELS as the ordered single source of truth from CHANNEL_REGISTRY", () => {
    expect(CHANNELS).toEqual(["email", "sms", "telegram", "signal", "whatsapp", "apprise"]);
    expect(Object.keys(CHANNEL_REGISTRY)).toEqual([...CHANNELS]);
    for (const channel of CHANNELS) {
      expect(getChannelDescriptor(channel).id).toBe(channel);
      expect(isRegisteredChannel(channel)).toBe(true);
    }
  });

  it("excludes unimplemented and deferred channels from registration", () => {
    for (const candidate of ["web_push", "guest_message", "unknown", ""]) {
      expect(isRegisteredChannel(candidate)).toBe(false);
    }
  });

  it("declares active adapter kinds and operations across registered channels", () => {
    const verifiableKinds = [
      "event_update",
      "confirmation",
      "approval",
      "host_alert",
      "connection_verification",
    ] as const;

    for (const channel of CHANNELS) {
      const descriptor = getChannelDescriptor(channel);
      const expectedKinds =
        channel === "whatsapp"
          ? (["event_update", "confirmation", "approval", "host_alert"] as const)
          : verifiableKinds;
      expect(descriptor.adapterKinds).toEqual(expectedKinds);
      const supported = NOTIFICATION_OPERATIONS.filter((op) => {
        if (op === "system_alerts") return channel === "email" || channel === "apprise";
        if (op === "login" || op === "rsvp_proof" || op === "connection_verification") {
          return (
            channel !== "whatsapp" && (channel !== "apprise" || op === "connection_verification")
          );
        }
        if (op === "invitation") {
          return channel === "email" || channel === "sms" || channel === "whatsapp";
        }
        return true;
      });
      expect(descriptor.operations).toEqual(supported);
      for (const operation of NOTIFICATION_OPERATIONS) {
        expect(channelSupportsOperation(channel, operation)).toBe(supported.includes(operation));
      }
      for (const kind of expectedKinds) {
        expect(channelSupportsKind(channel, kind)).toBe(true);
      }
      if (channel === "whatsapp") {
        expect(channelSupportsKind(channel, "connection_verification")).toBe(false);
      }
    }
  });

  it("enforces per-operation payload field allowlists and projects fields", () => {
    expect(channelPermitsPayloadField("email", "login", "magic_link")).toBe(true);
    expect(channelPermitsPayloadField("email", "login", "one_time_code")).toBe(true);
    expect(channelPermitsPayloadField("email", "login", "event_slug")).toBe(false);

    expect(channelPermitsPayloadField("sms", "rsvp_proof", "one_time_code")).toBe(true);
    expect(channelPermitsPayloadField("sms", "updates", "one_time_code")).toBe(false);
    expect(channelPermitsPayloadField("sms", "host_alerts", "rsvp_status_counts")).toBe(true);
    expect(channelPermitsPayloadField("sms", "host_alerts", "dashboard_link")).toBe(false);

    expect(channelPermitsPayloadField("telegram", "approval", "event_slug")).toBe(false);
    expect(channelPermitsPayloadField("telegram", "host_alerts", "dashboard_link")).toBe(false);
    expect(
      channelPermitsPayloadField("telegram", "confirmation", "manage_notifications_link")
    ).toBe(true);

    expect(
      projectPayloadFields("telegram", "host_alerts", {
        event_title: "Party",
        event_slug: "party",
        guest_name: "Ada",
        guest_note: "Hi",
        rsvp_status_counts: "Going: 1",
        dashboard_link: "https://example.test/dashboard",
        one_time_code: "12345678",
      })
    ).toEqual({
      event_title: "Party",
      event_slug: "party",
      guest_name: "Ada",
      guest_note: "Hi",
      rsvp_status_counts: "Going: 1",
    });
  });

  it("normalizes and masks destinations consistently with preferences re-exports", () => {
    expect(preferences.CHANNELS).toBe(CHANNELS);
    expect(preferences.normalizeDestination).toBe(normalizeDestination);
    expect(preferences.maskDestination).toBe(maskDestination);

    expect(normalizeDestination("email", "  Alice@Example.COM ")).toBe("alice@example.com");
    expect(normalizeDestination("sms", " +1 (555) 123-4567 ")).toBe("+15551234567");
    expect(normalizeDestination("telegram", "  12345  ")).toBe("12345");
    expect(normalizeDestination("signal", "  +12345  ")).toBe("+12345");

    expect(maskDestination("email", "private@example.com")).toBe("p•••e@example.com");
    expect(maskDestination("email", "ab@example.com")).toBe("a•••@example.com");
    expect(maskDestination("email", "not-an-email")).toBe("••••");
    expect(maskDestination("email", "trailing@")).toBe("••••");
    expect(maskDestination("sms", "+15551234567")).toBe("•••• 4567");
    expect(maskDestination("telegram", "123456789")).toBe("•••• 6789");
    expect(maskDestination("whatsapp", "+15551234567")).toBe("•••• 4567");
    expect(maskDestination("apprise", "organizer:evt:host")).toBe("•••• host");
  });

  it("keeps VERIFIABLE_CHANNELS and LOGIN_SERVICES isolated from WhatsApp and shared-tier push", () => {
    expect(VERIFIABLE_CHANNELS).toEqual(["email", "sms", "telegram", "signal"]);
    expect(isVerifiableChannel("whatsapp")).toBe(false);
    expect(isVerifiableChannel("apprise")).toBe(false);

    expect(isLoginService("whatsapp")).toBe(false);
    expect(isLoginService("apprise")).toBe(false);
    expect(isLoginService("discord")).toBe(false);
    expect(isLoginService("slack")).toBe(false);
    expect(isLoginService("ntfy")).toBe(false);
    expect(isLoginService("ntfys")).toBe(false);
    for (const service of ["pushover", "pushbullet", "personal_telegram", "barks"] as const) {
      expect(isLoginService(service)).toBe(true);
      expect(LOGIN_SERVICES[service].recipientTier).toBe("private");
    }
  });

  it("classifies private vs shared Apprise endpoints and projects tier payloads", () => {
    for (const provider of ["discord", "slack", "ntfy", "ntfys", "custom", undefined, null]) {
      expect(getRecipientTier(provider)).toBe("shared");
    }
    for (const provider of ["pushover", "pushbullet", "telegram", "barks"]) {
      expect(getRecipientTier(provider)).toBe("private");
    }
    expect(APPRISE_TIER_PAYLOAD_FIELDS.shared.updates).toEqual(["event_title", "dashboard_link"]);

    const full = {
      event_title: "Secret Gala",
      event_slug: "secret-gala",
      guest_name: "Ada Lovelace",
      guest_note: "Bringing dessert",
      update_body: "Gate code 9942",
      rsvp_status_counts: "Going: 2 · Maybe: 0 · No: 0",
      private_rsvp_link: "https://example.test/e/secret-gala/rsvp?token=tok_secret",
      manage_notifications_link:
        "https://example.test/e/secret-gala/notifications?token=tok_secret",
      dashboard_link: "https://example.test/dashboard",
    };

    expect(projectAppriseTierPayload("shared", "confirmation", full, true)).toEqual({
      event_title: "Secret Gala",
      dashboard_link: "https://example.test/dashboard",
    });
    expect(projectAppriseTierPayload("shared", "confirmation", full, false)).toEqual({
      dashboard_link: "https://example.test/dashboard",
    });
    expect(projectAppriseTierPayload("shared", "host_alerts", full, true)).toEqual({
      event_title: "Secret Gala",
      rsvp_status_counts: "Going: 2 · Maybe: 0 · No: 0",
      dashboard_link: "https://example.test/dashboard",
    });
    expect(projectAppriseTierPayload("shared", "host_alerts", full, false)).toEqual({
      dashboard_link: "https://example.test/dashboard",
    });
    expect(projectAppriseTierPayload("private", "confirmation", full, false)).toEqual({
      event_title: "Secret Gala",
      event_slug: "secret-gala",
      guest_name: "Ada Lovelace",
      private_rsvp_link: "https://example.test/e/secret-gala/rsvp?token=tok_secret",
      manage_notifications_link:
        "https://example.test/e/secret-gala/notifications?token=tok_secret",
    });
  });

  it("enforces fail-closed assertSharedPayloadSafe checks without false positives", () => {
    expect(assertSharedPayloadSafe("   ", { isPublicTitle: true })).toEqual({
      ok: false,
      violation: "empty_body",
    });
    expect(
      assertSharedPayloadSafe("Open https://example.test/e/party/rsvp?token=abc", {
        isPublicTitle: true,
      })
    ).toEqual({ ok: false, violation: "private_url_or_token" });
    expect(
      assertSharedPayloadSafe("Secret token_1234", { isPublicTitle: true, editToken: "token_1234" })
    ).toEqual({ ok: false, violation: "edit_token" });
    expect(
      assertSharedPayloadSafe("Code 87654321", { isPublicTitle: true, oneTimeCode: "87654321" })
    ).toEqual({ ok: false, violation: "one_time_code" });
    expect(
      assertSharedPayloadSafe("Secret Gala updated\nhttps://example.test/dashboard", {
        isPublicTitle: false,
        eventTitle: "Secret Gala",
      })
    ).toEqual({ ok: false, violation: "non_public_event_title" });
    expect(
      assertSharedPayloadSafe("Private alert\nGoing: 1", {
        isPublicTitle: false,
        rsvpStatusCounts: "Going: 1",
      })
    ).toEqual({ ok: false, violation: "non_public_counts" });
    expect(
      assertSharedPayloadSafe("Public Party updated (Ada)", {
        isPublicTitle: true,
        eventTitle: "Public Party",
        guestName: "Ada",
      })
    ).toEqual({ ok: false, violation: "guest_name" });
    expect(
      assertSharedPayloadSafe("Public Party updated: bring pie", {
        isPublicTitle: true,
        eventTitle: "Public Party",
        updateBody: "bring pie",
      })
    ).toEqual({ ok: false, violation: "update_body" });

    // Legitimate shared minimal notice passes even with short names or "host" in localhost/dashboard
    expect(
      assertSharedPayloadSafe(
        "Public Party updated\nGoing: 1 · Maybe: 0 · No: 0\nhttp://localhost:3000/dashboard",
        {
          isPublicTitle: true,
          eventTitle: "Public Party",
          eventSlug: "host",
          guestName: "Ed",
          guestNote: "Al",
          rsvpStatusCounts: "Going: 1 · Maybe: 0 · No: 0",
          updateBody: "In",
        }
      )
    ).toEqual({ ok: true });
  });
});
