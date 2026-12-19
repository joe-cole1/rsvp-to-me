import { describe, expect, it } from "vitest";
import {
  AppriseBuilderError,
  assertSafeAppriseQueryParams,
  buildDiscordPersonalUrl,
  buildNtfyPersonalUrl,
  buildPushbulletPersonalUrl,
  buildPushoverPersonalUrl,
  buildReviewedProviderUrl,
  buildSlackPersonalUrl,
  buildTelegramGatewayUrl,
  buildTelegramPersonalUrl,
  FORBIDDEN_APPRISE_QUERY_PARAMS,
  REVIEWED_PERSONAL_PROVIDERS,
} from "@/lib/apprise/builders";

const VALID_TELEGRAM_TOKEN = "123456789:AAHfiqksKZ8WmR2zSjiQ7_v4TMAKdiHm9T0";
const VALID_TELEGRAM_CHAT_ID = "987654321";

describe("lib/apprise/builders.ts", () => {
  it("builds a single-recipient Telegram gateway URL for private chat IDs", () => {
    expect(
      buildTelegramGatewayUrl({
        botToken: VALID_TELEGRAM_TOKEN,
        chatId: VALID_TELEGRAM_CHAT_ID,
      })
    ).toBe(`tgram://${VALID_TELEGRAM_TOKEN}/${VALID_TELEGRAM_CHAT_ID}`);
    expect(
      buildTelegramPersonalUrl({
        botToken: VALID_TELEGRAM_TOKEN,
        chatId: VALID_TELEGRAM_CHAT_ID,
      })
    ).toBe(`tgram://${VALID_TELEGRAM_TOKEN}/${VALID_TELEGRAM_CHAT_ID}`);
  });

  it("rejects negative group/channel IDs, multi-recipient payloads, and malformed tokens without leaking secrets", () => {
    for (const badChatId of [
      "-1001234567890",
      "012345",
      "1234",
      "123456,789012",
      "123456/789012",
      "123456?cc=x",
    ]) {
      expect(() =>
        buildTelegramGatewayUrl({ botToken: VALID_TELEGRAM_TOKEN, chatId: badChatId })
      ).toThrow(AppriseBuilderError);
    }

    const secretToken = "999999:SUPER_SECRET_TOKEN_VALUE_123456789";
    let caught: unknown;
    try {
      buildTelegramGatewayUrl({ botToken: secretToken, chatId: "-1001234567890" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppriseBuilderError);
    expect((caught as Error).message).not.toContain(secretToken);

    expect(() =>
      buildTelegramGatewayUrl({ botToken: "bad-token", chatId: VALID_TELEGRAM_CHAT_ID })
    ).toThrow(AppriseBuilderError);
  });

  it("builds reviewed fixed-origin personal provider URLs", () => {
    expect(REVIEWED_PERSONAL_PROVIDERS).toEqual([
      "discord",
      "pushover",
      "ntfy",
      "slack",
      "pushbullet",
      "telegram",
      "gchat",
      "prowl",
    ]);

    expect(
      buildDiscordPersonalUrl({
        webhookId: "123456789012345678",
        webhookToken: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789",
      })
    ).toBe(
      "discord://123456789012345678/ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
    );

    expect(
      buildPushoverPersonalUrl({
        userKey: "uQiRzpo4DXghDmr9QzzfQu27cmVRsG",
        apiToken: "azGDORePK8gMaC0QOYAMyEEuzJnyUi",
        device: "pixel-9",
      })
    ).toBe("pover://uQiRzpo4DXghDmr9QzzfQu27cmVRsG@azGDORePK8gMaC0QOYAMyEEuzJnyUi/pixel-9");

    expect(() =>
      buildPushoverPersonalUrl({
        userKey: "uQiRzpo4DXghDmr9QzzfQu27cmVRsG",
        apiToken: "azGDORePK8gMaC0QOYAMyEEuzJnyUi",
        device: "",
      })
    ).toThrow(AppriseBuilderError);
    expect(() =>
      buildPushoverPersonalUrl({
        userKey: "uQiRzpo4DXghDmr9QzzfQu27cmVRsG",
        apiToken: "azGDORePK8gMaC0QOYAMyEEuzJnyUi",
      } as unknown as Parameters<typeof buildPushoverPersonalUrl>[0])
    ).toThrow(AppriseBuilderError);
    for (const allDevices of ["ALL_DEVICES", "all_devices"]) {
      expect(() =>
        buildPushoverPersonalUrl({
          userKey: "uQiRzpo4DXghDmr9QzzfQu27cmVRsG",
          apiToken: "azGDORePK8gMaC0QOYAMyEEuzJnyUi",
          device: allDevices,
        })
      ).toThrow(AppriseBuilderError);
    }

    expect(buildNtfyPersonalUrl({ topic: "rsvp_alerts" })).toBe("ntfys://ntfy.sh/rsvp_alerts");
    expect(buildNtfyPersonalUrl({ topic: "rsvp_alerts", token: "tk_abcdefghijklmnop" })).toBe(
      "ntfys://tk_abcdefghijklmnop@ntfy.sh/rsvp_alerts"
    );
    expect(() =>
      buildNtfyPersonalUrl({ topic: "rsvp_alerts", token: "non_tk_token_123456" })
    ).toThrow(AppriseBuilderError);

    expect(
      buildSlackPersonalUrl({
        tokenA: "T00000000",
        tokenB: "B00000000",
        tokenC: "XXXXXXXXXXXXXXXXXXXXXXXX",
      })
    ).toBe("slack://T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX");

    expect(
      buildPushbulletPersonalUrl({
        accessToken: "o.1234567890abcdef1234567890",
        deviceId: "device-1",
      })
    ).toBe("pbul://o.1234567890abcdef1234567890/device-1");
    expect(() =>
      buildPushbulletPersonalUrl({
        accessToken: "o.1234567890abcdef1234567890",
        deviceId: "",
      })
    ).toThrow(AppriseBuilderError);
    expect(() =>
      buildPushbulletPersonalUrl({
        accessToken: "o.1234567890abcdef1234567890",
      } as unknown as Parameters<typeof buildPushbulletPersonalUrl>[0])
    ).toThrow(AppriseBuilderError);
    for (const allDevices of ["ALL_DEVICES", "all_devices"]) {
      expect(() =>
        buildPushbulletPersonalUrl({
          accessToken: "o.1234567890abcdef1234567890",
          deviceId: allDevices,
        })
      ).toThrow(AppriseBuilderError);
    }
  });

  it("dispatches reviewed providers via buildReviewedProviderUrl and rejects unreviewed providers like bark", () => {
    expect(
      buildReviewedProviderUrl({
        provider: "ntfy",
        topic: "my-topic",
      })
    ).toBe("ntfys://ntfy.sh/my-topic");

    expect(
      buildReviewedProviderUrl({
        provider: "telegram",
        botToken: VALID_TELEGRAM_TOKEN,
        chatId: VALID_TELEGRAM_CHAT_ID,
      })
    ).toBe(`tgram://${VALID_TELEGRAM_TOKEN}/${VALID_TELEGRAM_CHAT_ID}`);

    expect(() =>
      buildReviewedProviderUrl({ provider: "bark" } as unknown as Parameters<
        typeof buildReviewedProviderUrl
      >[0])
    ).toThrow(AppriseBuilderError);
  });

  it("strictly enforces ntfys://ntfy.sh/{topic} and rejects host/path/query smuggling", () => {
    const built = buildNtfyPersonalUrl({ topic: "alerts-1" });
    expect(built.startsWith("ntfys://ntfy.sh/")).toBe(true);
    expect(built.startsWith("ntfy://")).toBe(false);

    for (const badTopic of [
      "alerts/extra",
      "alerts?redirect=yes",
      "alerts,other",
      "evil.com/alerts",
      "alerts#frag",
      "",
    ]) {
      expect(() => buildNtfyPersonalUrl({ topic: badTopic })).toThrow(AppriseBuilderError);
    }
  });

  it("rejects forbidden query overrides (cc, bcc, to, redirect, verify, retries)", () => {
    for (const param of FORBIDDEN_APPRISE_QUERY_PARAMS) {
      expect(() => assertSafeAppriseQueryParams(new URLSearchParams({ [param]: "yes" }))).toThrow(
        AppriseBuilderError
      );
      expect(() =>
        assertSafeAppriseQueryParams(new URLSearchParams({ [param.toUpperCase()]: "yes" }))
      ).toThrow(AppriseBuilderError);
    }

    expect(() =>
      assertSafeAppriseQueryParams(new URLSearchParams({ format: "text" }))
    ).not.toThrow();
  });
});
