import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decryptConfigStrict, encryptConfig } from "@/lib/crypto";

const state = vi.hoisted(() => {
  const config = new Map<string, string>();
  return {
    config,
    mockConnectionUpdateMany: vi.fn(async () => ({ count: 0 })),
    mockBindingUpdateMany: vi.fn(async () => ({ count: 0 })),
    mockChallengeUpdateMany: vi.fn(async () => ({ count: 0 })),
    mockExecuteRaw: vi.fn(async () => 1),
    mockRecordDiagnostic: vi.fn(),
  };
});

vi.mock("@/lib/config", () => ({
  getSystemConfigMap: async () => Object.fromEntries(state.config.entries()),
  getFreshSystemConfigMap: async () => Object.fromEntries(state.config.entries()),
}));

vi.mock("@/lib/delivery-diagnostics", () => ({
  startDeliveryDiagnostic: () => state.mockRecordDiagnostic,
}));

vi.mock("@/lib/db", () => {
  const db = {
    $executeRaw: state.mockExecuteRaw,
    $transaction: async <T>(fn: (tx: Record<string, unknown>) => Promise<T>) =>
      fn(db as unknown as Record<string, unknown>),
    user: { count: vi.fn(async () => 0), findMany: vi.fn(async () => []) },
    magicToken: { deleteMany: vi.fn() },
    authTransaction: { deleteMany: vi.fn() },
    signInMethod: { updateMany: vi.fn(), deleteMany: vi.fn() },
    systemConfig: {
      findMany: async ({ where }: { where?: { key?: { in?: string[] } } } = {}) => {
        const keys = where?.key?.in ?? [...state.config.keys()];
        return keys
          .filter((key) => state.config.has(key))
          .map((key) => ({ key, value: state.config.get(key)! }));
      },
      findUnique: async ({ where }: { where: { key: string } }) =>
        state.config.has(where.key)
          ? { key: where.key, value: state.config.get(where.key)! }
          : null,
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { key: string };
        create: { key: string; value: string };
        update: { value: string };
      }) => {
        const value = state.config.has(where.key) ? update.value : create.value;
        state.config.set(where.key, value);
        return { key: where.key, value };
      },
      deleteMany: async ({ where }: { where: { key: { in: string[] } } }) => {
        let count = 0;
        for (const key of where.key.in) {
          if (state.config.delete(key)) count++;
        }
        return { count };
      },
    },
    notificationConnection: { updateMany: state.mockConnectionUpdateMany },
    notificationBinding: { updateMany: state.mockBindingUpdateMany },
    notificationChallenge: { updateMany: state.mockChallengeUpdateMany },
  };
  return { db };
});

import {
  fetchTelegramBotIdentity,
  resolveTelegramBotConfig,
  saveTelegramBotToken,
  sendTelegramAdminTest,
  TelegramBotSaveError,
  verifyTelegramPrivateChat,
} from "@/lib/apprise/telegram";

const TOKEN_A = "123456789:AAHfiqksKZ8WmR2zSjiQ7_v4TMAKdiHm9T0";
const TOKEN_A_ROTATED = "123456789:BBRotatedTokenValueForSameBotId123456";
const TOKEN_B = "987654321:CCDifferentBotTokenValueForReplacement12";

beforeEach(() => {
  state.config.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("lib/apprise/telegram", () => {
  it("validates bot identity via getMe and rejects mismatched or invalid tokens without leaking the token", async () => {
    expect(await fetchTelegramBotIdentity("bad-token")).toEqual({
      ok: false,
      error: "invalid_token",
    });

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json({
          ok: true,
          result: { id: 999999999, is_bot: true, username: "wrong_id_bot" },
        })
      )
      .mockResolvedValueOnce(Response.json({ ok: false }, { status: 401 }))
      .mockResolvedValueOnce(
        Response.json({
          ok: true,
          result: { id: 123456789, is_bot: true, username: "@rsvp_demo_bot" },
        })
      );

    expect(await fetchTelegramBotIdentity(TOKEN_A)).toEqual({
      ok: false,
      error: "invalid_response",
    });
    expect(await fetchTelegramBotIdentity(TOKEN_A)).toEqual({
      ok: false,
      error: "auth_rejected",
    });
    expect(await fetchTelegramBotIdentity(TOKEN_A)).toEqual({
      ok: true,
      botId: "123456789",
      botUsername: "rsvp_demo_bot",
    });
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it("enforces positive private user chats and rejects negative group/channel IDs before network calls", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    for (const badId of ["-1001234567890", "-4212345", "0", "123", "@username", "abc"]) {
      expect(await verifyTelegramPrivateChat(TOKEN_A, badId)).toEqual({
        ok: false,
        reason: "not_private",
      });
    }
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy
      .mockResolvedValueOnce(
        Response.json({ ok: true, result: { id: 555666777, type: "supergroup" } })
      )
      .mockResolvedValueOnce(
        Response.json(
          { ok: false, error_code: 400, description: "Bad Request: chat not found" },
          { status: 400 }
        )
      )
      .mockResolvedValueOnce(
        Response.json({ ok: true, result: { id: 555666777, type: "private" } }, { status: 500 })
      )
      .mockResolvedValueOnce(
        Response.json({ ok: true, result: { id: 555666777, type: "private" } })
      );

    expect(await verifyTelegramPrivateChat(TOKEN_A, "555666777")).toEqual({
      ok: false,
      reason: "not_private",
    });
    expect(await verifyTelegramPrivateChat(TOKEN_A, "555666777")).toEqual({
      ok: false,
      reason: "chat_not_started",
    });
    expect(await verifyTelegramPrivateChat(TOKEN_A, "555666777")).toEqual({
      ok: false,
      reason: "unreachable",
    });
    expect(await verifyTelegramPrivateChat(TOKEN_A, " 555666777 ")).toEqual({
      ok: true,
      chatId: "555666777",
    });
  });

  it("preserves enrollments on same-botId rotation and revokes/expires on different-botId replacement", async () => {
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json({
          ok: true,
          result: { id: 123456789, is_bot: true, username: "rsvp_bot_a" },
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          ok: true,
          result: { id: 123456789, is_bot: true, username: "rsvp_bot_a_renamed" },
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          ok: true,
          result: { id: 987654321, is_bot: true, username: "rsvp_bot_b" },
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          ok: true,
          result: { id: 987654321, is_bot: true, username: "rsvp_bot_b" },
        })
      );

    // 1. Initial configure
    const initial = await saveTelegramBotToken(TOKEN_A);
    expect(initial).toEqual({
      status: "configured",
      botId: "123456789",
      botUsername: "rsvp_bot_a",
      revokedConnections: 0,
      revokedBindings: 0,
    });
    expect(decryptConfigStrict(state.config.get("telegram_bot_token")!)).toBe(TOKEN_A);
    expect(state.config.get("telegram_bot_id")).toBe("123456789");
    expect(state.config.get("telegram_bot_username")).toBe("rsvp_bot_a");
    expect(state.mockChallengeUpdateMany).not.toHaveBeenCalled();

    // 2. Same-botId token rotation preserves active enrollments & bindings
    const rotated = await saveTelegramBotToken(TOKEN_A_ROTATED);
    expect(rotated).toEqual({
      status: "rotated",
      botId: "123456789",
      botUsername: "rsvp_bot_a_renamed",
      revokedConnections: 0,
      revokedBindings: 0,
    });
    expect(decryptConfigStrict(state.config.get("telegram_bot_token")!)).toBe(TOKEN_A_ROTATED);
    expect(state.mockChallengeUpdateMany).not.toHaveBeenCalled();

    // 2b. requireConfirmOnReplace rejects different-botId replacement before mutating
    await expect(
      saveTelegramBotToken(TOKEN_B, { requireConfirmOnReplace: true })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof TelegramBotSaveError &&
        err.code === "replace_confirmation_required" &&
        err.currentBotId === "123456789" &&
        err.currentBotUsername === "rsvp_bot_a_renamed"
    );
    expect(state.config.get("telegram_bot_id")).toBe("123456789");

    // 3. Different-botId replacement revokes connections (incrementing generation), bindings, and open challenges
    state.mockConnectionUpdateMany.mockResolvedValueOnce({ count: 3 });
    state.mockBindingUpdateMany.mockResolvedValueOnce({ count: 4 });
    const replaced = await saveTelegramBotToken(TOKEN_B);
    expect(replaced).toEqual({
      status: "replaced",
      botId: "987654321",
      botUsername: "rsvp_bot_b",
      revokedConnections: 3,
      revokedBindings: 4,
    });
    expect(state.mockConnectionUpdateMany).toHaveBeenLastCalledWith({
      where: {
        channel: "telegram",
        revokedAt: null,
        OR: [{ botId: null }, { botId: { not: "987654321" } }],
      },
      data: { status: "REVOKED", revokedAt: expect.any(Date), generation: { increment: 1 } },
    });
    expect(state.mockBindingUpdateMany).toHaveBeenLastCalledWith({
      where: {
        channel: "telegram",
        revokedAt: null,
        OR: [{ botId: null }, { botId: { not: "987654321" } }],
      },
      data: { revokedAt: expect.any(Date) },
    });
    expect(state.mockChallengeUpdateMany).toHaveBeenCalledWith({
      where: { channel: "telegram", usedAt: null },
      data: { usedAt: expect.any(Date) },
    });

    // 4. Clearing deletes token & identity and expires open challenges
    state.mockChallengeUpdateMany.mockClear();
    const cleared = await saveTelegramBotToken("   ");
    expect(cleared.status).toBe("cleared");
    expect(state.config.has("telegram_bot_token")).toBe(false);
    expect(state.config.has("telegram_bot_id")).toBe(false);
    expect(state.config.has("telegram_bot_username")).toBe(false);
    expect(state.mockChallengeUpdateMany).toHaveBeenCalledOnce();
  });

  it("fails closed when encrypted token or bot identity is corrupt or disabled", async () => {
    expect(await resolveTelegramBotConfig({})).toEqual({ status: "unconfigured" });
    expect(
      await resolveTelegramBotConfig({
        telegram_bot_token: encryptConfig(TOKEN_A),
        telegram_bot_id: "123456789",
        telegram_bot_username: "rsvp_bot",
        telegram_enabled: "false",
      })
    ).toEqual({ status: "disabled", botId: "123456789", botUsername: "rsvp_bot" });
    expect(
      await resolveTelegramBotConfig({
        telegram_bot_token: "corrupt-value",
        telegram_bot_id: "123456789",
        telegram_bot_username: "rsvp_bot",
      })
    ).toEqual({ status: "invalid", reason: "invalid_token" });
    expect(
      await resolveTelegramBotConfig({
        telegram_bot_token: encryptConfig(TOKEN_A),
        telegram_bot_id: "999999999",
        telegram_bot_username: "rsvp_bot",
      })
    ).toEqual({ status: "invalid", reason: "missing_bot_identity" });
  });

  it("sends admin test message to a verified private chat via Apprise and records diagnostic", async () => {
    state.config.set("telegram_server", "http://apprise:8000");
    state.config.set("apprise_api_url", "http://apprise:8000");
    state.config.set("telegram_bot_token", encryptConfig(TOKEN_A));
    state.config.set("telegram_bot_id", "123456789");
    state.config.set("telegram_bot_username", "rsvp_bot");
    state.config.set("telegram_enabled", "false");

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        Response.json({ ok: true, result: { id: 555666777, type: "private" } })
      )
      .mockResolvedValueOnce(Response.json({ error: null, details: ["OK"] }));

    expect(await sendTelegramAdminTest("-10012345", "en-US")).toEqual({
      success: false,
      errorCode: "invalid_chat_id",
    });
    expect(await sendTelegramAdminTest("555666777", "en-US")).toEqual({ success: true });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(state.mockRecordDiagnostic).toHaveBeenCalledWith([{ status: "accepted" }]);
  });
});
