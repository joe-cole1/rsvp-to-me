// #1055 root causes: a selection change reset destinations the form can't offer, enrollment took
// the exclusive sign-in configuration lock, and deleting an administrator alerted nobody.
import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "../integration/helpers/db";
import { performImmediateUserDeletion, scheduleUserDeletion } from "@/lib/account-deletion";
import { changePush } from "@/lib/notifications/push";

const send = vi.hoisted(() => vi.fn());
const alert = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/apprise/client", () => ({ sendAppriseNotificationWithSignal: send }));
vi.mock("@/lib/notifications/system-alerts", () => ({ dispatchSystemAlert: alert }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: async () => ({ success: true }) }));
vi.mock("@/lib/clientIp", () => ({ isTrustedIpConfigured: () => false }));

const userId = "owner";
const eventId = "event";
const change = (action: Parameters<typeof changePush>[1], event?: string) =>
  changePush(userId, action, "en-US", event);
const config = (key: string, value: string) =>
  db.systemConfig.upsert({ where: { key }, create: { key, value }, update: { value } });
async function enroll(label: string, url: string) {
  await db.notificationChallenge.updateMany({ data: { createdAt: new Date(Date.now() - 120000) } });
  await change({ action: "begin", label, provider: "ntfys", fields: { url } });
  const { id } = await db.notificationConnection.findFirstOrThrow({ where: { userId, label } });
  const code = send.mock.calls.at(-1)?.[1].body.match(/\b\d{8}\b/)?.[0];
  await change({ action: "verify", id, code });
  return id;
}
const selected = async () =>
  (await db.notificationConnection.findMany({ where: { userId, selected: true } }))
    .map((row) => row.id)
    .sort();
const bound = async () =>
  (
    await db.notificationBinding.findMany({
      where: { settingsId: `organizer:${eventId}:${userId}`, revokedAt: null },
    })
  )
    .map((row) => row.connectionId)
    .sort();

beforeEach(async () => {
  await truncateAll();
  alert.mockClear();
  send.mockReset().mockResolvedValue({ status: "accepted" });
  await config("apprise_api_url", "http://apprise:8000");
  await config("push_ntfys", "true");
  await config("apprise_trusted_origins", "https://one.example https://two.example");
  await db.user.create({ data: { id: userId, email: "host@example.test", role: "HOST" } });
  await db.event.create({
    data: {
      id: eventId,
      hostId: userId,
      slug: "party",
      title: "Party",
      startAt: new Date("2099-01-01"),
      status: "PUBLISHED",
    },
  });
});

describe("paused destinations", () => {
  it("stay selected for the profile and the event, but can't be newly selected", async () => {
    const one = await enroll("One", "ntfys://one.example/first");
    const two = await enroll("Two", "ntfys://two.example/second");
    const both = [one, two].sort();
    await change({ action: "select", mode: "INHERIT", ids: both, revision: 0 });
    await change({ action: "select", mode: "CUSTOM", ids: both, revision: 0 }, eventId);

    await config("apprise_trusted_origins", "https://two.example");
    await change({ action: "select", mode: "INHERIT", ids: [one], revision: 1 });
    expect(await selected()).toEqual([one]);
    await change({ action: "select", mode: "CUSTOM", ids: [one], revision: 1 }, eventId);
    expect(await bound()).toEqual([one]);

    await change({ action: "select", mode: "INHERIT", ids: [two], revision: 2 });
    await change({ action: "select", mode: "CUSTOM", ids: [two], revision: 2 }, eventId);
    await expect(
      change({ action: "select", mode: "INHERIT", ids: [one, two], revision: 3 })
    ).rejects.toThrow();
    expect(await selected()).toEqual([two]);
  });

  it("keep their event binding while the whole service is switched off", async () => {
    const one = await enroll("One", "ntfys://one.example/first");
    await change({ action: "select", mode: "CUSTOM", ids: [one], revision: 0 }, eventId);
    await config("push_ntfys", "false");
    await change({ action: "select", mode: "CUSTOM", ids: [], revision: 1 }, eventId);
    expect(await bound()).toEqual([one]);
    await change({ action: "select", mode: "INHERIT", ids: [], revision: 2 }, eventId);
    expect(await bound()).toEqual([]);
  });
});

it("enrolls while a sign-in holds the shared configuration lock", async () => {
  await db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended('telegram:bot-config',0))`;
      await change({
        action: "begin",
        label: "One",
        provider: "ntfys",
        fields: { url: "ntfys://one.example/first" },
      });
    },
    { timeout: 20000 }
  );
  expect(await db.notificationConnection.count({ where: { userId, label: "One" } })).toBe(1);
});

describe("administrator deletion", () => {
  const admin = () => db.user.create({ data: { id: "admin", role: "ADMIN" } });
  it("alerts once when scheduled and not again at the purge", async () => {
    await admin();
    await scheduleUserDeletion("admin");
    await vi.waitFor(() => expect(alert).toHaveBeenCalledExactlyOnceWith("revoke"));
    await performImmediateUserDeletion("admin");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(alert).toHaveBeenCalledOnce();
  });
  it("alerts on immediate deletion, and never for other roles", async () => {
    await performImmediateUserDeletion(userId);
    await admin();
    await performImmediateUserDeletion("admin");
    await vi.waitFor(() => expect(alert).toHaveBeenCalledExactlyOnceWith("revoke"));
  });
});
