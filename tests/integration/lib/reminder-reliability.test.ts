// #849 regression: exercise real date recomputation, due selection and claims in
// PostgreSQL; mocks of Prisma alone cannot verify the timestamp/interval SQL.
import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { holdTransaction, waitForLockWaiters } from "../helpers/concurrency";
import { db, truncateAll } from "../helpers/db";
const m = vi.hoisted(() => ({ guard: vi.fn(), deliver: vi.fn(), session: vi.fn() }));
vi.mock("@/app/actions/event/shared", () => ({ assertHostOrCohost: m.guard, assertHost: m.guard }));
vi.mock("@/lib/session", () => ({ getSession: m.session }));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: async () => {} }));
vi.mock("@/lib/activity", () => ({ logActivity: async () => {} }));
vi.mock("@/lib/notifications/service", () => ({ deliver: m.deliver }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
import { saveEventDates } from "@/app/actions/event/settings";
import { processReminders } from "@/lib/reminders";
async function fixture() {
  const host = await db.user.create({ data: { role: "HOST" } });
  const session = await db.session.create({
    data: {
      userId: host.id,
      token: "tok-reminder-fixture",
      expiresAt: new Date(Date.now() + 86_400_000),
    },
  });
  const event = await db.event.create({
    data: {
      title: "Party",
      slug: "reminder-fixture",
      hostId: host.id,
      startAt: new Date("2099-01-01T12:00:00Z"),
      timezone: "UTC",
      status: "PUBLISHED",
    },
  });
  m.guard.mockResolvedValue(event);
  m.session.mockResolvedValue({ userId: host.id, sessionId: session.id, role: "HOST" });
  return event;
}
beforeEach(async () => {
  await truncateAll();
  await db.cronLock.deleteMany();
  vi.clearAllMocks();
  m.deliver.mockResolvedValue({});
});
describe("#849 rescheduled occurrences with PostgreSQL", () => {
  it("rearms future offsets and consumes elapsed offsets on a changed start", async () => {
    const event = await fixture();
    await db.notificationSchedule.createMany({
      data: [24, 168].map((hoursBefore) => ({
        eventId: event.id,
        hoursBefore,
        consumedAt: new Date(),
      })),
    });
    const later = new Date(Date.now() + 72 * 3600000);
    await saveEventDates(event.id, later.toISOString().slice(0, 16), null);
    const rows = await db.notificationSchedule.findMany({ where: { eventId: event.id } });
    expect(rows.find((row) => row.hoursBefore === 24)?.consumedAt).toBeNull();
    expect(rows.find((row) => row.hoursBefore === 168)?.consumedAt).toBeInstanceOf(Date);
    await saveEventDates(event.id, "2099-01-01T12:00", null);
    expect(
      await db.notificationSchedule.count({ where: { eventId: event.id, consumedAt: null } })
    ).toBe(2);
  });
  it("preserves consumed occurrences when only the end time changes", async () => {
    const event = await fixture();
    const consumedAt = new Date("2026-01-01T00:00:00Z");
    const slot = await db.notificationSchedule.create({
      data: { eventId: event.id, hoursBefore: 24, consumedAt },
    });
    await saveEventDates(event.id, "2099-01-01T12:00", "2099-01-01T14:00");
    expect(
      (await db.notificationSchedule.findUniqueOrThrow({ where: { id: slot.id } })).consumedAt
    ).toEqual(consumedAt);
  });
  it("loads and consumes only due active schedules, and sends only Going/Maybe", async () => {
    const event = await fixture();
    await db.event.update({
      where: { id: event.id },
      data: { startAt: new Date(Date.now() + 90 * 60000) },
    });
    await db.notificationSchedule.createMany({
      data: [
        { eventId: event.id, hoursBefore: 2 },
        { eventId: event.id, hoursBefore: 1 },
        { eventId: event.id, hoursBefore: 4, enabled: false },
        { eventId: event.id, hoursBefore: 24, consumedAt: new Date() },
      ],
    });
    for (const status of ["GOING", "MAYBE", "NO", "INVITED"] as const)
      await db.rSVP.create({
        data: {
          eventId: event.id,
          guestName: status,
          contacts: {
            create: { channel: "email", destination: status.toLowerCase() + "@example.test" },
          },
          guestEmail: `${status}@example.test`,
          status,
          approved: true,
        },
      });
    await processReminders();
    expect(
      m.deliver.mock.calls[0][1]
        .map((r: { destinations: { email: string } }) => r.destinations.email)
        .sort()
    ).toEqual(["going@example.test", "maybe@example.test"]);
    const slots = await db.notificationSchedule.findMany({ where: { eventId: event.id } });
    expect(slots.find((row) => row.hoursBefore === 2)?.consumedAt).toBeInstanceOf(Date);
    expect(slots.find((row) => row.hoursBefore === 1)?.consumedAt).toBeNull();
    await processReminders();
    expect(m.deliver).toHaveBeenCalledTimes(1);
  });
});

describe("reminder safeguards with PostgreSQL", () => {
  it("never reminds or nudges a guest the host has not approved", async () => {
    const event = await fixture();
    await db.event.update({
      where: { id: event.id },
      data: { startAt: new Date(Date.now() + 10 * 3600000) },
    });
    await db.notificationSchedule.createMany({
      data: [
        { eventId: event.id, hoursBefore: 24 },
        { eventId: event.id, kind: "nudge", hoursBefore: 72 },
      ],
    });
    for (const approved of [true, false])
      for (const status of ["GOING", "MAYBE", "INVITED"] as const) {
        const email = `${status}-${approved ? "approved" : "pending"}@example.test`.toLowerCase();
        const rsvp = await db.rSVP.create({
          data: {
            eventId: event.id,
            guestName: email,
            guestEmail: email,
            status,
            approved,
            responded: status !== "INVITED",
            contacts: { create: { channel: "email", destination: email } },
          },
        });
        if (status === "INVITED")
          await db.invitation.create({
            data: { eventId: event.id, rsvpId: rsvp.id, channel: "EMAIL", sentTo: email },
          });
      }
    await processReminders();
    expect(
      m.deliver.mock.calls
        .flatMap((call) => call[1])
        .map((r: { destinations: { email: string } }) => r.destinations.email)
        .sort()
    ).toEqual([
      "going-approved@example.test",
      "invited-approved@example.test",
      "maybe-approved@example.test",
    ]);
  });

  it("lets only one of two overlapping runs claim an occurrence", async () => {
    const event = await fixture();
    await db.event.update({
      where: { id: event.id },
      data: { startAt: new Date(Date.now() + 90 * 60000) },
    });
    const slot = await db.notificationSchedule.create({
      data: { eventId: event.id, hoursBefore: 2 },
    });
    await db.rSVP.create({
      data: {
        eventId: event.id,
        guestName: "Guest",
        guestEmail: "guest@example.test",
        status: "GOING",
        approved: true,
        contacts: { create: { channel: "email", destination: "guest@example.test" } },
      },
    });
    // Both runs select the slot as due, then wait here before claiming it.
    const gate = await holdTransaction("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      "schedule:" + event.id,
    ]);
    const runs: Promise<void>[] = [];
    try {
      runs.push(processReminders());
      await waitForLockWaiters(1);
      // The first run outlives its lease, so the job lock no longer stops a second one.
      await db.$executeRaw`UPDATE "CronLock" SET "expireAt" = CURRENT_TIMESTAMP - INTERVAL '1 second'`;
      runs.push(processReminders());
      await waitForLockWaiters(2);
    } finally {
      await gate.release();
      await Promise.all(runs);
    }
    expect(m.deliver).toHaveBeenCalledTimes(1);
    expect(
      (await db.notificationSchedule.findUniqueOrThrow({ where: { id: slot.id } })).consumedAt
    ).toBeInstanceOf(Date);
  });
});
