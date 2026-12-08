import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "../helpers/db";
import { hashToken } from "@/lib/hash";

const mocks = vi.hoisted(() => ({
  sessionUser: vi.fn(),
  session: vi.fn(),
  adminEmail: "admin@example.test",
}));

vi.mock("@/lib/session-user", () => ({ getSessionUser: mocks.sessionUser }));
vi.mock("@/lib/session", () => ({
  getSession: mocks.session,
  revokeUserSessions: vi.fn(),
}));
vi.mock("@/lib/clientIp", () => ({
  isTrustedIpConfigured: () => false,
  getClientIp: async () => "127.0.0.1",
}));
vi.mock("@/lib/rateLimit", () => ({
  rateLimit: async () => ({ success: true, limit: 100, remaining: 99, reset: new Date() }),
}));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => new Headers(),
}));
vi.mock("@/i18n/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/i18n/server")>();
  return {
    ...actual,
    getRequestLocale: async () => "en-US" as const,
    getRequestTranslator: () => actual.getTranslator("en-US"),
    getBrowserLocale: async () => null,
  };
});

import { saveTelegramBotToken } from "@/lib/apprise/telegram";
import {
  readManagement,
  requestDestinationProof,
  saveManagement,
  verifyDestinationProof,
} from "@/lib/notifications/manage";
import { bindNotificationConnection } from "@/app/actions/notifications";
import { notifyEventUpdate } from "@/lib/notifications/event-update";
import { describeRsvpRoutes } from "@/lib/notifications/resolve";
import { notifyHostAlert, notifyRsvp } from "@/lib/notifications/service";
import { processReminders } from "@/lib/reminders";
import { createGuestRsvp } from "@/lib/rsvp-service";
import { recentDeliveryDiagnostics } from "@/lib/delivery-diagnostics";

const BOT_A_TOKEN = "123456789:AAHfiqksKZ8WmR2zSjiQ7_v4TMAKdiHm9T0";
const BOT_A_ROTATED = "123456789:BBRotatedTokenSameBotIdentity1234567890";
const BOT_B_TOKEN = "987654321:CCReplacedBotTokenDifferentBotId1234567";
const PRIVATE_CHAT_ID = "555666777";
const HOST_CHAT_ID = "555666888";

type CapturedAppriseCall = {
  urls: string;
  body: string;
  format?: string;
};

const servers: ReturnType<typeof createServer>[] = [];
const sockets = new Set<Socket>();
const captured: CapturedAppriseCall[] = [];
let appriseUrl = "";
let chatTypes: Record<string, string> = {};
const originalFetch = globalThis.fetch;

beforeAll(async () => {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (req.url === "/status") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            degraded: false,
            stateless_enabled: true,
            status: { details: ["OK"] },
          })
        );
        return;
      }
      if (req.url === "/details") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ version: "2.2.0", schemas: ["tgram"] }));
        return;
      }
      if (req.url === "/notify") {
        captured.push(JSON.parse(raw) as CapturedAppriseCall);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: null, details: ["OK"] }));
        return;
      }
      res.writeHead(404).end();
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind capture server");
  appriseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  await Promise.all(
    servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve())))
  );
});

beforeEach(async () => {
  await truncateAll();
  await db.$executeRaw`TRUNCATE TABLE "DeliveryDiagnostic", "NotificationConnection", "NotificationChallenge", "NotificationSettings" RESTART IDENTITY CASCADE`;
  captured.length = 0;
  chatTypes = {
    [PRIVATE_CHAT_ID]: "private",
    [HOST_CHAT_ID]: "private",
    "999000111": "group",
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("https://api.telegram.org/")) {
        if (url.endsWith("/getMe")) {
          const isBotB = url.includes(BOT_B_TOKEN);
          return Response.json({
            ok: true,
            result: {
              id: isBotB ? 987654321 : 123456789,
              is_bot: true,
              username: isBotB ? "rsvp_new_bot" : "rsvp_main_bot",
            },
          });
        }
        if (url.endsWith("/getChat")) {
          const parsed = JSON.parse(String(init?.body ?? "{}")) as { chat_id?: string };
          const chatId = String(parsed.chat_id ?? "");
          const type = chatTypes[chatId];
          if (!type) {
            return Response.json(
              { ok: false, error_code: 400, description: "chat not found" },
              { status: 400 }
            );
          }
          return Response.json({
            ok: true,
            result: { id: Number(chatId), type },
          });
        }
      }
      return originalFetch(input, init);
    })
  );

  await db.systemConfig.upsert({
    where: { key: "apprise_api_url" },
    create: { key: "apprise_api_url", value: appriseUrl },
    update: { value: appriseUrl },
  });
  await db.systemConfig.upsert({
    where: { key: "email_enabled" },
    create: { key: "email_enabled", value: "false" },
    update: { value: "false" },
  });
  await db.systemConfig.upsert({
    where: { key: "sms_enabled" },
    create: { key: "sms_enabled", value: "false" },
    update: { value: "false" },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function latestChallengeCode(where: { userId?: string; rsvpId?: string }) {
  // We read the known 8-digit code by intercepting the verification message in `captured`!
  const msg = captured.at(-1)?.body ?? "";
  const match = /\b(\d{8})\b/.exec(msg);
  if (!match) {
    throw new Error(`No 8-digit code captured for ${JSON.stringify(where)} in: ${msg}`);
  }
  return match[1];
}

describe("Telegram end-to-end notification flow (real Postgres + Apprise capture)", () => {
  it("completes onboarding, dual-write, delivery for updates/reminders/confirmations/approvals/host alerts, rotation, and bot replacement revocation", async () => {
    const host = await db.user.create({
      data: { email: "host@example.test", name: "Host", role: "HOST" },
    });
    const guest = await db.user.create({
      data: { email: "guest@example.test", name: "Guest", role: "GUEST" },
    });
    const event = await db.event.create({
      data: {
        title: "Telegram Gala",
        slug: "telegram-gala",
        hostId: host.id,
        startAt: new Date(Date.now() + 30 * 60 * 1000),
        status: "PUBLISHED",
        visibility: "PUBLIC",
        hostAlertEmail: true,
        hostAlertSms: false,
      },
    });

    // 1. Admin configures Telegram bot (getMe stores botId + username)
    const botInit = await saveTelegramBotToken(BOT_A_TOKEN);
    expect(botInit).toMatchObject({
      status: "configured",
      botId: "123456789",
      botUsername: "rsvp_main_bot",
    });

    // 2. Guest enrolls Telegram on profile; negative & group IDs are rejected
    mocks.sessionUser.mockResolvedValue({ id: guest.id, role: "GUEST" });
    await expect(
      requestDestinationProof(
        { kind: "profile" },
        { channel: "telegram", destination: "-10012345" }
      )
    ).rejects.toThrow("telegramPrivateChatOnly");
    await expect(
      requestDestinationProof(
        { kind: "profile" },
        { channel: "telegram", destination: "999000111" }
      )
    ).rejects.toThrow("telegramPrivateChatOnly");

    const guestChallenge = await requestDestinationProof(
      { kind: "profile" },
      { channel: "telegram", destination: PRIVATE_CHAT_ID }
    );
    const guestCode = await latestChallengeCode({ userId: guest.id });
    await verifyDestinationProof(
      { kind: "profile" },
      { challengeId: guestChallenge.challengeId, code: guestCode }
    );

    const guestConnection = await db.notificationConnection.findUniqueOrThrow({
      where: { userId_channel: { userId: guest.id, channel: "telegram" } },
    });
    expect(guestConnection.botId).toBe("123456789");
    expect(guestConnection.generation).toBe(1);

    // 3. Host enrolls Telegram on profile too
    mocks.sessionUser.mockResolvedValue({ id: host.id, role: "HOST" });
    const hostChallenge = await requestDestinationProof(
      { kind: "profile" },
      { channel: "telegram", destination: HOST_CHAT_ID }
    );
    const hostCode = await latestChallengeCode({ userId: host.id });
    await verifyDestinationProof(
      { kind: "profile" },
      { challengeId: hostChallenge.challengeId, code: hostCode }
    );
    const hostMgmt = await readManagement({ kind: "profile" });
    await saveManagement(
      { kind: "profile" },
      {
        revision: hostMgmt.revision,
        categories: [
          { category: "updates", channels: ["telegram"] },
          { category: "reminders", channels: ["telegram"] },
          { category: "confirmations", channels: ["telegram"] },
          { category: "host_alerts", channels: ["telegram"] },
        ],
      }
    );

    // 4. Guest creates an RSVP (verifying RsvpContact dual-write for email), then binds Telegram
    const rsvp = await db.rSVP.create({
      data: {
        eventId: event.id,
        userId: guest.id,
        guestName: "Guest",
        guestEmail: "guest@example.test",
        status: "GOING",
        approved: true,
        responded: true,
      },
    });
    const emailReceipt = randomUUID();
    const emailChallenge = await db.rsvpContactChallenge.create({
      data: {
        eventId: event.id,
        channel: "email",
        destination: "second@example.test",
        secretHash: hashToken("12345678"),
        receiptHash: hashToken(emailReceipt),
        verifiedAt: new Date(),
        expiresAt: new Date(Date.now() + 15 * 60 * 1000),
      },
    });
    const guestRsvpRes = await createGuestRsvp(
      {
        eventId: event.id,
        guestName: "Second Guest",
        guestEmail: "second@example.test",
        status: "GOING",
        plusOneCount: 0,
      },
      [{ challengeId: emailChallenge.id, receipt: emailReceipt }]
    );
    expect(guestRsvpRes.success).toBe(true);
    if (guestRsvpRes.success) {
      const dualWritten = await db.rsvpContact.findUnique({
        where: { rsvpId_channel: { rsvpId: guestRsvpRes.id, channel: "email" } },
      });
      expect(dualWritten?.destination).toBe("second@example.test");
    }

    mocks.sessionUser.mockResolvedValue({ id: guest.id, role: "GUEST" });
    await bindNotificationConnection(
      { kind: "rsvp", slug: event.slug, token: rsvp.editToken },
      guestConnection.id
    );
    const tgContact = await db.rsvpContact.findUnique({
      where: { rsvpId_channel: { rsvpId: rsvp.id, channel: "telegram" } },
    });
    expect(tgContact?.destination).toBe(PRIVATE_CHAT_ID);

    const described = await describeRsvpRoutes(rsvp.id, ["updates"]);
    expect(described?.contacts.telegram).toMatchObject({
      state: "ready",
      destination: PRIVATE_CHAT_ID,
      proved: true,
    });

    // Consent toggle: confirm Telegram is offered and enabled, then toggle updates off/on
    const mgmt = await readManagement({ kind: "profile" });
    expect(mgmt.offered).toContain("telegram");
    expect(mgmt.telegramBotUsername).toBe("rsvp_main_bot");

    await saveManagement(
      { kind: "profile" },
      {
        revision: mgmt.revision,
        categories: [
          { category: "updates", channels: [] },
          { category: "reminders", channels: ["telegram"] },
          { category: "confirmations", channels: ["telegram"] },
          { category: "host_alerts", channels: ["telegram"] },
        ],
      }
    );

    captured.length = 0;
    const optedOutSummary = await notifyEventUpdate(event.id, event.slug, "upd-0", "Muted update");
    expect(optedOutSummary.accepted).toBe(0);
    expect(captured).toHaveLength(0);

    await saveManagement(
      { kind: "profile" },
      {
        revision: mgmt.revision + 1,
        categories: [
          { category: "updates", channels: ["telegram"] },
          { category: "reminders", channels: ["telegram"] },
          { category: "confirmations", channels: ["telegram"] },
          { category: "host_alerts", channels: ["telegram"] },
        ],
      }
    );

    // 5. Captured deliveries across updates, reminders, confirmations, approvals, and host alerts
    captured.length = 0;
    const updSummary = await notifyEventUpdate(event.id, event.slug, "upd-1", "Meet at 7pm");
    expect(updSummary.accepted).toBe(1);
    expect(captured.at(-1)?.urls).toBe(`tgram://${BOT_A_TOKEN}/${PRIVATE_CHAT_ID}`);
    expect(captured.at(-1)?.body).toContain("Meet at 7pm");

    await db.notificationSchedule.create({
      data: {
        eventId: event.id,
        kind: "reminder",
        hoursBefore: 1,
        enabled: true,
        recipientRouting: true,
      },
    });
    const remBefore = captured.length;
    await processReminders();
    expect(
      captured
        .slice(remBefore)
        .some(
          (c) =>
            c.urls === `tgram://${BOT_A_TOKEN}/${PRIVATE_CHAT_ID}` &&
            c.body.includes("Telegram Gala")
        )
    ).toBe(true);

    const confBefore = captured.length;
    await notifyRsvp(rsvp.id, {
      kind: "confirmation",
      id: "conf-1",
      options: {
        guestName: "Guest",
        eventTitle: event.title,
        eventSlug: event.slug,
        eventId: event.id,
        status: "GOING",
        editToken: rsvp.editToken,
        startAt: event.startAt,
        endAt: null,
        timezone: "UTC",
        locationType: "TBD",
        locationName: null,
        locationAddress: null,
        virtualUrl: null,
      },
    });
    expect(captured.length).toBe(confBefore + 1);
    expect(captured.at(-1)?.body).toContain(rsvp.editToken);

    const appBefore = captured.length;
    await notifyRsvp(rsvp.id, {
      kind: "approval",
      id: "app-1",
      options: {
        guestName: "Guest",
        eventTitle: event.title,
        eventSlug: event.slug,
        approved: true,
        message: "See you there",
      },
    });
    expect(captured.length).toBe(appBefore + 1);
    expect(captured.at(-1)?.body).toContain("See you there");
    expect(captured.at(-1)?.body).not.toContain(event.slug);

    const hostBefore = captured.length;
    await notifyHostAlert(event.id, {
      kind: "host_alert",
      id: "ha-1",
      options: {
        guestName: "Guest",
        status: "GOING",
        plusOneCount: 0,
        note: "Bringing drinks",
        eventTitle: event.title,
        eventSlug: event.slug,
        goingCount: 2,
        maybeCount: 0,
        noCount: 0,
      },
    });
    expect(captured.length).toBe(hostBefore + 1);
    expect(captured.at(-1)?.urls).toBe(`tgram://${BOT_A_TOKEN}/${HOST_CHAT_ID}`);
    expect(captured.at(-1)?.body).toContain("Bringing drinks");
    expect(captured.at(-1)?.body).not.toContain("/dashboard");

    // 6. Same-botId token rotation preserves enrollments & bindings and uses the rotated token
    const rot = await saveTelegramBotToken(BOT_A_ROTATED);
    expect(rot).toMatchObject({ status: "rotated", revokedConnections: 0, revokedBindings: 0 });
    const diagSentAt = Date.now();
    const afterRotBefore = captured.length;
    await notifyEventUpdate(event.id, event.slug, "upd-rot", "Rotated bot token works");
    expect(captured.length).toBe(afterRotBefore + 1);
    expect(captured.at(-1)?.urls).toBe(`tgram://${BOT_A_ROTATED}/${PRIVATE_CHAT_ID}`);

    // Open challenge before replacement must expire on replacement
    const openBeforeReplace = await requestDestinationProof(
      { kind: "rsvp", slug: event.slug, token: rsvp.editToken },
      { channel: "telegram", destination: PRIVATE_CHAT_ID }
    );

    // 7. Different-botId replacement revokes enrollments/bindings (generation++) and expires open challenges
    const replaced = await saveTelegramBotToken(BOT_B_TOKEN);
    expect(replaced).toMatchObject({
      status: "replaced",
      botId: "987654321",
      revokedConnections: 2,
      revokedBindings: 1,
    });

    const revokedConn = await db.notificationConnection.findUniqueOrThrow({
      where: { id: guestConnection.id },
    });
    expect(revokedConn.revokedAt).not.toBeNull();
    expect(revokedConn.generation).toBe(2);

    const expiredChallenge = await db.notificationChallenge.findUniqueOrThrow({
      where: { id: openBeforeReplace.challengeId },
    });
    expect(expiredChallenge.usedAt).not.toBeNull();

    const blockedAfterReplace = captured.length;
    const postReplaceSummary = await notifyEventUpdate(
      event.id,
      event.slug,
      "upd-post-replace",
      "Should not send"
    );
    expect(postReplaceSummary.accepted).toBe(0);
    expect(captured.length).toBe(blockedAfterReplace);

    // 8. Verify DeliveryDiagnostic recorded Telegram/Apprise entries and survives non-UTC PostgreSQL TimeZone on one connection
    await new Promise((r) => setTimeout(r, 100));
    await db.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL TIME ZONE 'Asia/Seoul'`;
      const diagHistory = await recentDeliveryDiagnostics("telegram", tx);
      expect(diagHistory.available).toBe(true);
      if (diagHistory.available) {
        expect(diagHistory.entries.length).toBeGreaterThan(0);
        expect(diagHistory.entries[0]).toMatchObject({
          channel: "telegram",
          provider: "apprise",
          outcome: "accepted",
        });
        expect(Math.abs(diagHistory.entries[0].at - diagSentAt)).toBeLessThan(15_000);
      }
    });
  });

  it("serializes concurrent verifyDestinationProof and saveTelegramBotToken replacement without deadlock", async () => {
    const user = await db.user.create({
      data: { email: "race@example.test", name: "Race", role: "GUEST" },
    });
    await saveTelegramBotToken(BOT_A_TOKEN);
    mocks.sessionUser.mockResolvedValue({ id: user.id, role: "GUEST" });
    const challenge = await requestDestinationProof(
      { kind: "profile" },
      { channel: "telegram", destination: PRIVATE_CHAT_ID }
    );
    const code = await latestChallengeCode({ userId: user.id });

    const [verifyOutcome, replaceOutcome] = await Promise.allSettled([
      verifyDestinationProof({ kind: "profile" }, { challengeId: challenge.challengeId, code }),
      saveTelegramBotToken(BOT_B_TOKEN),
    ]);

    expect(replaceOutcome.status).toBe("fulfilled");
    if (verifyOutcome.status === "rejected") {
      expect(verifyOutcome.reason).toBeInstanceOf(Error);
      expect((verifyOutcome.reason as Error).message).not.toMatch(/40P01|deadlock/i);
    }

    const activeConn = await db.notificationConnection.findFirst({
      where: { userId: user.id, channel: "telegram", revokedAt: null },
    });
    expect(activeConn).toBeNull();
  });
});
