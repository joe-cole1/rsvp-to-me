// #1017: missing or rotated browser cookies bypassed workload limits, and a
// bot replacement confirmation was not bound to a live administrator session.
import "@/tests/helpers/english-request-locale";
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { db, truncateAll } from "@/tests/integration/helpers/db";
import { digest, newSession } from "@/lib/login-methods";
import { startPasskeyAction } from "@/app/actions/passkeys";
import { usableMethodIds } from "@/lib/method-policy";
import { encryptConfig } from "@/lib/crypto";
import { previewBotChange, saveTelegramBotToken } from "@/lib/apprise/telegram";

const m = vi.hoisted(() => ({
  set: vi.fn(),
  origin: "https://events.example.test",
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ origin: m.origin }),
  cookies: async () => ({ get: () => undefined, set: m.set }),
}));
beforeEach(async () => {
  await truncateAll();
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", m.origin);
  vi.stubEnv("TRUSTED_IP_HEADER", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

async function nearLimit(key: string, points: number) {
  await db.rateLimit.create({ data: { key, points, expireAt: new Date(Date.now() + 60000) } });
}
it("bounds concurrent cookie-less passkey starts before issuing cookies or per-browser rows", async () => {
  await nearLimit(digest("passkey", "begin", "anonymous"), 299);
  const results = await Promise.all(
    Array.from({ length: 4 }, () => startPasskeyAction({ purpose: "login" }))
  );
  expect(results.filter(Boolean)).toHaveLength(1);
  expect(m.set).toHaveBeenCalledTimes(1);
  expect(m.set).toHaveBeenCalledWith(
    "__Host-rsvp-passkey",
    expect.any(String),
    expect.objectContaining({ secure: true, httpOnly: true, path: "/", sameSite: "strict" })
  );
  expect(await db.authTransaction.count()).toBe(1);
  expect(await db.rateLimit.count()).toBe(2);
});
it("rejects wrong origins before allocating a browser identity", async () => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://other.example.test");
  expect(await startPasskeyAction({ purpose: "login" })).toBeNull();
  expect(m.set).not.toHaveBeenCalled();
  expect(await db.rateLimit.count()).toBe(0);
});
const bot = "123456789";
const token = (id: string, letter = "a") => id + ":" + letter.repeat(35);
async function setup() {
  const settings = {
    telegram_bot_id: bot,
    telegram_bot_username: "fixture_bot",
    telegram_bot_token: encryptConfig(token(bot)),
    apprise_api_url: "http://apprise:8000",
    telegram_server: "http://apprise:8000",
  };
  await db.systemConfig.createMany({
    data: Object.entries(settings).map(([key, value]) => ({ key, value })),
  });
}
const response = (result: object) => Response.json({ ok: true, result });
it.each(["", "987654321"])(
  "preserves on rotation, checks the administrator, and revokes on change to %s",
  async (next) => {
    await setup();
    const userId = "operator";
    await db.user.create({
      data: { id: userId, role: "ADMIN", activatedAt: new Date(), email: "operator@example.test" },
    });
    const email = await db.signInMethod.findFirstOrThrow({ where: { userId, service: "email" } });
    const linked = await db.signInMethod.create({
      data: {
        userId,
        service: "telegram",
        verifiedAt: new Date(),
        delivery: { create: { channel: "telegram", botId: bot, destination: "12345678" } },
      },
    });
    const network = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(response({ id: Number(bot), username: "fixture_bot", is_bot: true }));
    await saveTelegramBotToken(token(bot, "b"));
    expect(await usableMethodIds(db, userId)).toEqual([linked.id]);
    const candidate = next ? token(next) : "";
    expect((await previewBotChange(candidate, "fixture")).blocked).toBe(1);
    await db.signInMethod.update({ where: { id: email.id }, data: { verifiedAt: new Date() } });
    const admin = (await newSession(db, userId, email.id)).session;
    const other = (await newSession(db, userId, email.id)).session;
    await newSession(db, userId, linked.id);
    const { revision, blocked } = await previewBotChange(candidate, admin.sessionId);
    expect(blocked).toBe(0);
    if (next)
      network.mockImplementation(async () =>
        response({ id: Number(next), username: "new_bot", is_bot: true })
      );
    await expect(saveTelegramBotToken(candidate, { admin: other, revision })).rejects.toThrow();
    await db.session.delete({ where: { id: admin.sessionId } });
    await expect(saveTelegramBotToken(candidate, { admin, revision })).rejects.toThrow();
    expect(await usableMethodIds(db, userId)).toContain(linked.id);
    const fresh = await previewBotChange(candidate, other.sessionId);
    await saveTelegramBotToken(candidate, { admin: other, revision: fresh.revision });
    expect(await usableMethodIds(db, userId)).toEqual([email.id]);
    expect(await db.signInMethod.findUniqueOrThrow({ where: { id: linked.id } })).toMatchObject({
      revokedAt: expect.any(Date),
    });
    expect(await db.session.count({ where: { methodId: email.id } })).toBe(1);
  }
);
