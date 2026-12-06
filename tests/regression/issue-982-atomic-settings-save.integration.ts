// #982 §4 (QC audit #977, task 782f0fbb): a failed RSVP settings save could still
// change the event.
//
// Root cause: saveEventSettings updated the event row first, then created the
// missing reminder and nudge schedules in separate writes. When creating them
// failed, the UI reported a failed save and restored the old value, but the event
// row had already been saved with RSVPs on and no schedules.
//
// Fix: the event update and the schedules commit in one transaction, and pages
// refresh only after the commit.
import "@/tests/helpers/english-request-locale";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "../integration/helpers/db";

const m = vi.hoisted(() => ({ session: vi.fn(), revalidate: vi.fn() }));
vi.mock("@/lib/session", () => ({ getSession: m.session }));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: m.revalidate }));

import { saveEventSettings } from "@/app/actions/event/settings";

const FAIL_FN = "issue_982_fail_schedule";

async function infoOnlyEvent() {
  const host = await db.user.create({
    data: { email: `host-${Math.random()}@example.com`, role: "HOST" },
  });
  const event = await db.event.create({
    data: {
      title: "Info only",
      slug: `info-982-${Math.random().toString(36).slice(2)}`,
      hostId: host.id,
      startAt: new Date("2099-01-01"),
      status: "PUBLISHED",
      visibility: "PUBLIC",
      rsvpEnabled: false,
      commentsEnabled: true,
    },
  });
  m.session.mockResolvedValue({ userId: host.id, email: host.email, role: "HOST" });
  return event;
}

beforeEach(async () => {
  await truncateAll();
  await db.notificationSchedule.deleteMany();
  vi.clearAllMocks();
});

afterEach(async () => {
  await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${FAIL_FN} ON "NotificationSchedule"`);
  await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${FAIL_FN}()`);
});

describe("#982 §4: turning RSVPs on saves the setting and its schedules together", () => {
  it("leaves the event unchanged when creating the schedules fails", async () => {
    const event = await infoOnlyEvent();
    await db.$executeRawUnsafe(`
      CREATE FUNCTION ${FAIL_FN}() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'simulated schedule failure';
      END $$ LANGUAGE plpgsql`);
    await db.$executeRawUnsafe(
      `CREATE TRIGGER ${FAIL_FN} BEFORE INSERT ON "NotificationSchedule" FOR EACH ROW EXECUTE FUNCTION ${FAIL_FN}()`
    );

    await expect(
      saveEventSettings(event.id, { rsvpEnabled: true, commentsEnabled: false })
    ).rejects.toThrow();

    // A fresh read: neither setting in the failed save was stored.
    const stored = await db.event.findUniqueOrThrow({ where: { id: event.id } });
    expect(stored.rsvpEnabled).toBe(false);
    expect(stored.commentsEnabled).toBe(true);
    expect(await db.notificationSchedule.count({ where: { eventId: event.id } })).toBe(0);
    expect(m.revalidate).not.toHaveBeenCalled();
  });

  it("stores the setting and seeds the schedules once when the save succeeds", async () => {
    const event = await infoOnlyEvent();

    await expect(saveEventSettings(event.id, { rsvpEnabled: true })).resolves.toEqual({
      success: true,
    });
    await expect(saveEventSettings(event.id, { rsvpEnabled: true })).resolves.toEqual({
      success: true,
    });

    const stored = await db.event.findUniqueOrThrow({ where: { id: event.id } });
    expect(stored.rsvpEnabled).toBe(true);
    const schedules = await db.notificationSchedule.findMany({
      where: { eventId: event.id },
      orderBy: { hoursBefore: "asc" },
    });
    expect(schedules.map((s) => [s.kind, s.hoursBefore, s.consumedAt])).toEqual([
      ["reminder", 24, null],
      ["nudge", 72, null],
    ]);
    expect(m.revalidate).toHaveBeenCalledWith(`/e/${event.slug}/settings`);
  });
});
