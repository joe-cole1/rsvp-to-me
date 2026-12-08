import { describe, expect, it } from "vitest";
import {
  CHANNEL_REGISTRY,
  CHANNELS,
  NOTIFICATION_OPERATIONS,
  channelPermitsPayloadField,
  channelSupportsKind,
  channelSupportsOperation,
  getChannelDescriptor,
  isRegisteredChannel,
  maskDestination,
  normalizeDestination,
} from "@/lib/notifications/channels";
import * as preferences from "@/lib/notifications/preferences";

describe("notification channel registry", () => {
  it("keeps CHANNELS as the ordered single source of truth from CHANNEL_REGISTRY", () => {
    expect(CHANNELS).toEqual(["email", "sms"]);
    expect(Object.keys(CHANNEL_REGISTRY)).toEqual([...CHANNELS]);
    for (const channel of CHANNELS) {
      expect(getChannelDescriptor(channel).id).toBe(channel);
      expect(isRegisteredChannel(channel)).toBe(true);
    }
  });

  it("excludes unimplemented and deferred channels from registration", () => {
    for (const candidate of [
      "telegram",
      "signal",
      "whatsapp",
      "apprise",
      "web_push",
      "guest_message",
      "unknown",
      "",
    ]) {
      expect(isRegisteredChannel(candidate)).toBe(false);
    }
  });

  it("declares active adapter kinds and operations for email and sms without placeholders", () => {
    const expectedKinds = [
      "event_update",
      "confirmation",
      "approval",
      "host_alert",
      "connection_verification",
    ] as const;

    for (const channel of CHANNELS) {
      const descriptor = getChannelDescriptor(channel);
      expect(descriptor.adapterKinds).toEqual(expectedKinds);
      expect(descriptor.operations).toEqual(NOTIFICATION_OPERATIONS);
      for (const operation of NOTIFICATION_OPERATIONS) {
        expect(channelSupportsOperation(channel, operation)).toBe(true);
      }
      for (const kind of expectedKinds) {
        expect(channelSupportsKind(channel, kind)).toBe(true);
      }
    }
  });

  it("enforces per-operation payload field allowlists", () => {
    expect(channelPermitsPayloadField("email", "login", "magic_link")).toBe(true);
    expect(channelPermitsPayloadField("email", "login", "one_time_code")).toBe(true);
    expect(channelPermitsPayloadField("email", "login", "event_slug")).toBe(false);

    expect(channelPermitsPayloadField("sms", "rsvp_proof", "one_time_code")).toBe(true);
    expect(channelPermitsPayloadField("sms", "updates", "one_time_code")).toBe(false);
    expect(channelPermitsPayloadField("sms", "host_alerts", "rsvp_status_counts")).toBe(true);
    expect(channelPermitsPayloadField("sms", "host_alerts", "dashboard_link")).toBe(false);
  });

  it("normalizes and masks destinations consistently with preferences re-exports", () => {
    expect(preferences.CHANNELS).toBe(CHANNELS);
    expect(preferences.normalizeDestination).toBe(normalizeDestination);
    expect(preferences.maskDestination).toBe(maskDestination);

    expect(normalizeDestination("email", "  Alice@Example.COM ")).toBe("alice@example.com");
    expect(normalizeDestination("sms", " +1 (555) 123-4567 ")).toBe("+15551234567");
    expect(normalizeDestination("telegram", "  12345  ")).toBe("  12345  ");

    expect(maskDestination("email", "private@example.com")).toBe("p•••e@example.com");
    expect(maskDestination("email", "ab@example.com")).toBe("a•••@example.com");
    expect(maskDestination("email", "not-an-email")).toBe("••••");
    expect(maskDestination("email", "trailing@")).toBe("••••");
    expect(maskDestination("sms", "+15551234567")).toBe("•••• 4567");
    expect(maskDestination("telegram", "123456789")).toBe("•••• 6789");
  });
});
