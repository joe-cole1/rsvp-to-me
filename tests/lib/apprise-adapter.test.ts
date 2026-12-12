import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptConfig } from "@/lib/crypto";
import { createTransportContext } from "@/lib/notifications/transport";
import type {
  ApprovalMessage,
  ConfirmationMessage,
  EventUpdateMessage,
  HostAlertMessage,
  VerificationMessage,
} from "@/lib/notifications/types";

const state = vi.hoisted(() => ({
  config: {} as Record<string, string>,
  recorded: [] as { category: string; provider: string; outcomes: unknown[] }[],
}));

vi.mock("@/lib/config", () => ({
  getSystemConfigMap: async () => state.config,
  getFreshSystemConfigMap: async () => state.config,
}));

vi.mock("@/lib/delivery-diagnostics", () => ({
  startDeliveryDiagnostic:
    (_channel: string, category: string, provider: string) => (outcomes: unknown[]) => {
      state.recorded.push({ category, provider, outcomes });
    },
}));

import {
  createTelegramNotificationAdapter,
  renderTelegramMessage,
} from "@/lib/notifications/apprise-adapter";

const BOT_TOKEN = "123456789:AAHfiqksKZ8WmR2zSjiQ7_v4TMAKdiHm9T0";

beforeEach(() => {
  state.config = {
    telegram_server: "http://apprise:8000",
    apprise_api_url: "http://apprise:8000",
    telegram_bot_token: encryptConfig(BOT_TOKEN),
    telegram_bot_id: "123456789",
    telegram_bot_username: "rsvp_test_bot",
    telegram_enabled: "true",
  };
  state.recorded = [];
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("lib/notifications/apprise-adapter", () => {
  it("reports unavailable when Apprise or Telegram is unconfigured or disabled", async () => {
    state.config.telegram_enabled = "false";
    expect((await createTelegramNotificationAdapter()).available).toBe(false);

    state.config.telegram_enabled = "true";
    delete state.config.apprise_api_url;
    expect((await createTelegramNotificationAdapter()).available).toBe(false);
  });

  it("enforces ADR 0008 payload-field projection at the renderer boundary across all 5 message kinds", async () => {
    const verification: VerificationMessage = {
      kind: "connection_verification",
      id: "v1",
      code: "87654321",
    };
    expect((await renderTelegramMessage(verification, "en-US")).body).toContain("87654321");

    const confirmation: ConfirmationMessage = {
      kind: "confirmation",
      id: "c1",
      options: {
        guestName: "Ada",
        eventTitle: "Garden Party",
        eventSlug: "garden-party",
        eventId: "e1",
        status: "GOING",
        editToken: "secret-edit-token",
        startAt: new Date("2099-01-01T18:00:00Z"),
        endAt: null,
        timezone: "UTC",
        locationType: "PHYSICAL",
        locationName: "Secret Venue Address Should Not Leak",
        locationAddress: "123 Hidden St",
        virtualUrl: null,
      },
    };
    const confBody = (await renderTelegramMessage(confirmation, "en-US")).body;
    expect(confBody).toContain("Garden Party");
    expect(confBody).toContain("secret-edit-token");
    expect(confBody).toContain("/e/garden-party/notifications?token=secret-edit-token");
    expect(confBody).not.toContain("Secret Venue Address");
    expect(confBody).not.toContain("123 Hidden St");

    const approval: ApprovalMessage = {
      kind: "approval",
      id: "a1",
      options: {
        guestName: "Ada",
        eventTitle: "Garden Party",
        eventSlug: "garden-party-secret-slug",
        approved: true,
        message: "Welcome!",
      },
    };
    const approvalBody = (await renderTelegramMessage(approval, "en-US")).body;
    expect(approvalBody).toContain("Ada");
    expect(approvalBody).toContain("Garden Party");
    expect(approvalBody).toContain("Welcome!");
    // ADR 0008 §1: telegram/approval excludes event_slug.
    expect(approvalBody).not.toContain("garden-party-secret-slug");

    const hostAlert: HostAlertMessage = {
      kind: "host_alert",
      id: "h1",
      options: {
        guestName: "Ada",
        status: "GOING",
        plusOneCount: 1,
        note: "Bringing pie",
        eventTitle: "Garden Party",
        eventSlug: "garden-party",
        goingCount: 3,
        maybeCount: 1,
        noCount: 0,
      },
    };
    const hostBody = (await renderTelegramMessage(hostAlert, "en-US")).body;
    expect(hostBody).toContain("Ada");
    expect(hostBody).toContain("Going +1");
    expect(hostBody).toContain("Bringing pie");
    expect(hostBody).toContain("Going: 3");
    // ADR 0008 §1: telegram/host_alerts excludes dashboard_link.
    expect(hostBody).not.toContain("/dashboard");

    const update: EventUpdateMessage = {
      kind: "event_update",
      id: "u1",
      eventSlug: "garden-party",
      eventTitle: "Garden Party",
      body: "Doors open at 6",
      hostName: "Secret Host Name Should Not Leak",
      operation: "reminders",
    };
    const updateBody = (await renderTelegramMessage(update, "en-US")).body;
    expect(updateBody).toContain("Doors open at 6");
    expect(updateBody).toContain("/e/garden-party");
    // ADR 0008 §1: telegram/updates and telegram/reminders only permit event_title, event_slug, update_body.
    expect(updateBody).not.toContain("Secret Host Name Should Not Leak");
  });

  it("rejects negative/invalid chat IDs, enforces post-queue authorize(), and rechecks getChat before verification/confirmation", async () => {
    const adapter = await createTelegramNotificationAdapter();
    expect(adapter.available).toBe(true);

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      // 1. getChat returns a group for confirmation -> pre-submission failed/rejected without calling Apprise
      .mockResolvedValueOnce(Response.json({ ok: true, result: { id: 555666777, type: "group" } }))
      // 2. getChat returns private, then Apprise /notify returns accepted
      .mockResolvedValueOnce(
        Response.json({ ok: true, result: { id: 555666777, type: "private" } })
      )
      .mockResolvedValueOnce(Response.json({ error: null, details: ["OK"] }));

    const msg: VerificationMessage = {
      kind: "connection_verification",
      id: "v1",
      code: "12345678",
    };

    // Invalid/negative ID and revoked authorize() do not call fetch at all.
    const preChecks = await adapter.deliver(
      msg,
      [
        { recipientId: "neg", destination: "-10012345", locale: "en-US" },
        {
          recipientId: "revoked",
          destination: "555666777",
          locale: "en-US",
          authorize: async () => false,
        },
      ],
      createTransportContext()
    );
    expect(preChecks).toEqual([
      { status: "skipped", reason: "invalid_destination" },
      { status: "skipped", reason: "unavailable" },
    ]);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Non-private getChat rejects before Apprise /notify so fallback stays allowed.
    const nonPrivate = await adapter.deliver(
      msg,
      [{ recipientId: "g1", destination: "555666777", locale: "en-US" }],
      createTransportContext()
    );
    expect(nonPrivate).toEqual([{ status: "failed", reason: "rejected" }]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Valid private chat proceeds to Apprise /notify with X-Apprise-Log-Level: error and records diagnostic.
    const accepted = await adapter.deliver(
      msg,
      [{ recipientId: "u1", destination: "555666777", locale: "en-US" }],
      createTransportContext()
    );
    expect(accepted).toEqual([{ status: "accepted" }]);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(state.recorded.at(-1)).toEqual({
      category: "verification",
      provider: "apprise",
      outcomes: [{ status: "accepted" }],
    });
  });

  it("maps Apprise 5xx/400/dropped-ack conservatively to uncertain and never skips getChat on confirmation", async () => {
    const adapter = await createTelegramNotificationAdapter();
    vi.spyOn(globalThis, "fetch")
      // getChat fails with network error -> rejected pre-submission (0 Apprise sends)
      .mockRejectedValueOnce(new Error("network down"))
      // getChat succeeds, Apprise returns HTTP 400 -> uncertain (no fallback)
      .mockResolvedValueOnce(
        Response.json({ ok: true, result: { id: 555666777, type: "private" } })
      )
      .mockResolvedValueOnce(Response.json({ error: "bad" }, { status: 400 }));

    const confirmation: ConfirmationMessage = {
      kind: "confirmation",
      id: "c1",
      options: {
        guestName: "Ada",
        eventTitle: "Party",
        eventSlug: "party",
        eventId: "e1",
        status: "GOING",
        editToken: "tok",
        startAt: new Date("2099-01-01T18:00:00Z"),
        endAt: null,
        timezone: "UTC",
        locationType: "TBD",
        locationName: null,
        locationAddress: null,
        virtualUrl: null,
      },
    };

    expect(
      await adapter.deliver(
        confirmation,
        [{ recipientId: "u1", destination: "555666777", locale: "en-US" }],
        createTransportContext()
      )
    ).toEqual([{ status: "failed", reason: "rejected" }]);

    expect(
      await adapter.deliver(
        confirmation,
        [{ recipientId: "u1", destination: "555666777", locale: "en-US" }],
        createTransportContext()
      )
    ).toEqual([{ status: "uncertain", reason: "unconfirmed" }]);
  });

  it("re-checks authorize() and fresh bot credentials after getChat before /notify", async () => {
    const adapter = await createTelegramNotificationAdapter();
    const ROTATED_TOKEN = "123456789:BBRotatedTokenValueForSameBotId123456";
    const OTHER_TOKEN = "987654321:CCReplacedBotTokenValueDuringGetChat1";

    const msg: VerificationMessage = {
      kind: "connection_verification",
      id: "v-race",
      code: "99887766",
    };

    // 1. authorize() becomes false during getChat -> skipped before /notify
    let authCalls = 0;
    const fetchAuthRace = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json({ ok: true, result: { id: 555666777, type: "private" } })
      );
    expect(
      await adapter.deliver(
        msg,
        [
          {
            recipientId: "u-auth-race",
            destination: "555666777",
            locale: "en-US",
            authorize: async () => ++authCalls === 1,
          },
        ],
        createTransportContext()
      )
    ).toEqual([{ status: "skipped", reason: "unavailable" }]);
    expect(fetchAuthRace).toHaveBeenCalledTimes(1);

    vi.restoreAllMocks();

    // 2. Bot replaced with a different botId during getChat -> aborted before /notify
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => {
      state.config.telegram_bot_id = "987654321";
      state.config.telegram_bot_token = encryptConfig(OTHER_TOKEN);
      state.config.telegram_bot_username = "new_bot";
      return Response.json({ ok: true, result: { id: 555666777, type: "private" } });
    });
    expect(
      await adapter.deliver(
        msg,
        [{ recipientId: "u-bot-race", destination: "555666777", locale: "en-US" }],
        createTransportContext()
      )
    ).toEqual([{ status: "skipped", reason: "unavailable" }]);

    vi.restoreAllMocks();
    state.config.telegram_bot_id = "123456789";
    state.config.telegram_bot_token = encryptConfig(BOT_TOKEN);
    state.config.telegram_bot_username = "rsvp_test_bot";

    // 3. Same-botId token rotation during getChat uses the rotated token for /notify
    const fetchRotateRace = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(async () => {
        state.config.telegram_bot_token = encryptConfig(ROTATED_TOKEN);
        return Response.json({ ok: true, result: { id: 555666777, type: "private" } });
      })
      .mockResolvedValueOnce(Response.json({ error: null, details: ["OK"] }));

    expect(
      await adapter.deliver(
        msg,
        [{ recipientId: "u-rot", destination: "555666777", locale: "en-US" }],
        createTransportContext()
      )
    ).toEqual([{ status: "accepted" }]);
    expect(fetchRotateRace).toHaveBeenCalledTimes(2);
    const notifyBody = JSON.parse(String(fetchRotateRace.mock.calls[1]?.[1]?.body)) as {
      urls: string;
    };
    expect(notifyBody.urls).toBe(`tgram://${ROTATED_TOKEN}/555666777`);
  });
});
