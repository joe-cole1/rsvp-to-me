// #995: a queued alert must never outlive the authority or destination it was prepared for.
import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "../integration/helpers/db";
import { changePush, createPersonalAppriseAdapter } from "@/lib/notifications/push";
import { performImmediateUserDeletion } from "@/lib/account-deletion";
import { buildAccountExport } from "@/lib/account-export";
import { createTransportContext } from "@/lib/notifications/transport";
import type { HostAlertMessage, TransportContext } from "@/lib/notifications/types";

const send = vi.hoisted(() => vi.fn());
vi.mock("@/lib/apprise/client", () => ({ sendAppriseNotificationWithSignal: send }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: async () => ({ success: true }) }));
vi.mock("@/lib/clientIp", () => ({ isTrustedIpConfigured: () => false }));
const message: HostAlertMessage = {
  kind: "host_alert",
  id: "alert",
  options: {
    guestName: "SecretGuest",
    status: "GOING",
    plusOneCount: 0,
    note: "SecretNote",
    eventTitle: "stale",
    eventSlug: "secret-event",
    goingCount: 5,
    maybeCount: 2,
    noCount: 1,
  },
};
const userId = "owner";
const eventId = "event";
const change = (action: Parameters<typeof changePush>[1], event?: string) =>
  changePush(userId, action, "en-US", event);
const select = (ids: string[], event?: string, revision = 0) =>
  change({ action: "select", mode: "CUSTOM", ids, revision }, event);
const deliver = async (context = createTransportContext()) => {
  const adapter = await createPersonalAppriseAdapter();
  return adapter.deliver(
    message,
    [{ recipientId: userId, destination: `organizer:${eventId}:${userId}`, locale: "en-US" }],
    context
  );
};
async function pending(n: number, custom = false) {
  await db.notificationChallenge.updateMany({ data: { createdAt: new Date(Date.now() - 120000) } });
  await change({
    action: "begin",
    label: "Phone " + n,
    ...(custom
      ? { provider: "barks" as const, fields: { url: "barks://lan.example/privateDevice" + n } }
      : { provider: "ntfy" as const, fields: { topic: "privateDevice" + n } }),
  });
  const row = await db.notificationConnection.findFirstOrThrow({
    where: { userId, label: "Phone " + n },
  });
  expect(row.destination.startsWith("v2:")).toBe(true);
  expect(row.destination.includes("privateDevice")).toBe(false);
  expect(row.selected).toBe(false);
  const code = send.mock.calls.at(-1)?.[1].body.match(/\b\d{8}\b/)?.[0];
  expect(!!code).toBe(true);
  return { action: "verify" as const, id: row.id, code };
}
async function enroll(n: number, custom = false) {
  const proof = await pending(n, custom);
  await change(proof);
  return proof.id;
}
beforeEach(async () => {
  await truncateAll();
  // Diagnostics have no owner foreign key and survive the user cascade across runs.
  await db.deliveryDiagnostic.deleteMany({ where: { channel: "apprise", category: "event" } });
  send.mockReset().mockResolvedValue({ status: "accepted" });
  await db.systemConfig.createMany({
    data: [
      { key: "apprise_api_url", value: "http://apprise:8000" },
      { key: "push_ntfy", value: "true" },
      { key: "push_barks", value: "true" },
    ],
  });
  await db.user.create({ data: { id: userId, email: "host@example.test", role: "ADMIN" } });
  await db.notificationSettings.create({
    data: {
      id: `profile:${userId}`,
      userId,
      channels: ["apprise"],
      blockedChannels: [],
    },
  });
  await db.event.create({
    data: {
      id: eventId,
      hostId: userId,
      slug: "secret-event",
      title: "FreshTitle",
      startAt: new Date("2099-01-01"),
      status: "PUBLISHED",
      visibility: "PUBLIC",
      hostAlertsEnabled: true,
      rsvpEnabled: true,
    },
  });
});
describe("#995 PostgreSQL personal delivery", () => {
  it("enforces the SQL-only constraints and predicates", async () => {
    const checks = await db.$queryRaw<
      { name: string }[]
    >`SELECT conname AS name FROM pg_constraint WHERE contype='c' AND convalidated AND connamespace=current_schema()::regnamespace`;
    expect(checks.map((c) => c.name)).toEqual(
      expect.arrayContaining([
        "NotificationConnection_proof_check",
        "NotificationConnection_revocation_check",
        "NotificationConnection_endpoint_check",
        "NotificationBinding_destination_check",
        "NotificationChallenge_endpoint_check",
      ])
    );
    const indexes = await db.$queryRaw<
      { indexname: string; indexdef: string }[]
    >`SELECT indexname,indexdef FROM pg_indexes WHERE schemaname=current_schema() AND indexname IN ('NotificationConnection_single_unique','NotificationBinding_single_unique')`;
    expect(indexes).toHaveLength(2);
    for (const i of indexes) expect(i.indexdef).toMatch(/UNIQUE.*WHERE.*channel <> 'apprise'/);
    expect(indexes.find((i) => i.indexname.startsWith("NotificationConnection"))?.indexdef).toMatch(
      /status <> 'PENDING'/
    );
  });
  it("encrypts two independent endpoints and isolates mixed outcomes, diagnostics and export", async () => {
    const ids = [await enroll(1), await enroll(2)];
    expect(await deliver()).toEqual([{ status: "skipped", reason: "unavailable" }]);
    await select(ids);
    send.mockClear().mockResolvedValueOnce({ status: "failed", reason: "rejected" });
    expect(await deliver()).toEqual([{ status: "accepted" }]);
    expect(new Set(send.mock.calls.map((c) => c[1].urls)).size).toBe(2);
    const data = JSON.stringify(await buildAccountExport(userId));
    expect(data.includes("Phone 1")).toBe(true);
    expect(/privateDevice|ntfys:|v2:/.test(data)).toBe(false);
    await vi.waitFor(async () =>
      expect(
        await db.deliveryDiagnostic.count({ where: { channel: "apprise", category: "event" } })
      ).toBeGreaterThanOrEqual(2)
    );
    expect(
      (await db.deliveryDiagnostic.findMany({ where: { channel: "apprise", category: "event" } }))
        .map((d) => d.outcome)
        .sort()
    ).toEqual(["accepted", "failed"]);
    expect(JSON.stringify(await db.deliveryDiagnostic.findMany()).includes("privateDevice")).toBe(
      false
    );
  });
  it.each([
    ["PRIVATE", null, false],
    ["PUBLIC", "password", false],
    ["UNLISTED", null, true],
    ["PUBLIC", null, true],
  ] as const)(
    "refreshes privacy for %s with password %s",
    async (visibility, passwordHash, visible) => {
      await select([await enroll(1)]);
      await db.event.update({ where: { id: eventId }, data: { visibility, passwordHash } });
      expect((await deliver())[0].status).toBe("accepted");
      const body = send.mock.calls.at(-1)![1].body;
      expect(body.includes("FreshTitle")).toBe(visible);
      expect(body).toContain("/dashboard");
      expect(body).not.toMatch(/SecretGuest|SecretNote|secret-event|stale|@example/);
    }
  );
  it("limits pending enrollment and serializes competing fifth and sixth verifications", async () => {
    for (let n = 0; n < 4; n++) await enroll(n);
    const a = await pending(5),
      b = await pending(6);
    await pending(7);
    await expect(pending(8)).rejects.toThrow("rateLimited");
    const results = await Promise.allSettled([change(a), change(b)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await db.notificationConnection.count({ where: { status: "ACTIVE" } })).toBe(5);
  });
  it("requires revocation before deletion and distinguishes custom none from inheritance", async () => {
    const id = await enroll(1);
    await select([id]);
    await select([], eventId);
    expect((await deliver())[0].status).toBe("skipped");
    await select([id], eventId, 1);
    await expect(db.notificationConnection.delete({ where: { id } })).rejects.toThrow();
    await change({ action: "remove", id });
    expect(await db.notificationBinding.findFirstOrThrow()).toMatchObject({
      connectionId: null,
      revokedAt: expect.any(Date),
    });
    expect(await db.notificationChallenge.count()).toBe(0);
  });
  it.each([
    "demotion",
    "cohost removal",
    "generation",
    "selection",
    "account deletion",
    "server",
    "disable",
  ] as const)("rechecks %s when admitted to the queue", async (reason) => {
    const id = await enroll(1, reason === "demotion");
    await select([id]);
    if (reason === "cohost removal") {
      await db.user.create({ data: { id: "other", role: "HOST" } });
      await db.user.update({ where: { id: userId }, data: { role: "HOST" } });
      await db.event.create({
        data: { hostId: userId, title: "other", slug: "other", startAt: new Date("2099-01-01") },
      });
      await db.event.update({
        where: { id: eventId },
        data: { hostId: "other", coHosts: { create: { userId } } },
      });
    }
    send.mockClear();
    const queue: TransportContext = {
      async run(task) {
        switch (reason) {
          case "demotion":
            await db.user.update({ where: { id: userId }, data: { role: "HOST" } });
            break;
          case "cohost removal":
            await db.eventCoHost.deleteMany({ where: { eventId, userId } });
            break;
          case "generation":
            await db.notificationConnection.update({
              where: { id },
              data: { generation: { increment: 1 } },
            });
            break;
          case "selection":
            await select([], undefined, 1);
            break;
          case "account deletion":
            await performImmediateUserDeletion(userId);
            break;
          case "server":
            await db.systemConfig.update({
              where: { key: "apprise_api_url" },
              data: { value: "https://other.example" },
            });
            break;
          case "disable":
            await db.systemConfig.update({ where: { key: "push_ntfy" }, data: { value: "false" } });
            break;
        }
        return task(new AbortController().signal);
      },
    };
    expect((await deliver(queue))[0].status).toBe("skipped");
    expect(send).not.toHaveBeenCalled();
  });
  it("denies custom and injected destinations to hosts even if allowlisted", async () => {
    await db.user.update({ where: { id: userId }, data: { role: "HOST" } });
    await expect(pending(1, true)).rejects.toThrow("unauthorized");
    await expect(
      change({
        action: "begin",
        provider: "ntfy",
        fields: { topic: "other.example/topic" },
        label: "Phone",
      })
    ).rejects.toThrow("invalidDestination");
    expect(send).not.toHaveBeenCalled();
  });
});

it("rechecks approval for a host's self-hosted endpoint after queueing", async () => {
  await db.user.update({ where: { id: userId }, data: { role: "HOST" } });
  const key = "apprise_trusted_origins";
  await db.systemConfig.create({ data: { key, value: "https://lan.example" } });
  const id = await enroll(1, true);
  await select([id]);
  send.mockClear();
  const context = createTransportContext();
  await deliver({
    ...context,
    run: async (task, fallback) => {
      await db.systemConfig.deleteMany({ where: { key } });
      return context.run(task, fallback);
    },
  });
  expect(send).not.toHaveBeenCalled();
  // Saving while it is paused keeps the selection (#1055), but it can't be selected anew.
  await select([id], undefined, 1);
  await db.notificationConnection.update({ where: { id }, data: { selected: false } });
  await expect(select([id], undefined, 2)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});
