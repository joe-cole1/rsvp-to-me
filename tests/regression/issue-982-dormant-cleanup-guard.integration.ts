// #982 §2 (QC audit #977, task 782f0fbb): erasing dormant RSVPs could delete
// RSVPs on an event that had just started collecting them again.
//
// Root cause: deleteDormantRsvps checked `rsvpEnabled` on the event it loaded for
// the host check, then deleted the event's RSVPs by event ID in a separate step.
// If a co-host turned Collect RSVPs back on in between, the delete still ran.
//
// Fix: one transaction locks the event row, re-checks the flag and deletes.
// Saving the setting updates the same row, so it either waits for the delete or
// commits first and makes the cleanup refuse.
import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "../integration/helpers/db";
import { holdTransaction, waitForLockWaiters } from "../integration/helpers/concurrency";

const m = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("@/lib/session", () => ({ getSession: m.session }));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/activity", () => ({
  logActivity: vi.fn().mockResolvedValue(undefined),
  iconLabel: vi.fn().mockReturnValue(""),
}));

import { deleteDormantRsvps } from "@/app/actions/event/rsvp";
import { saveEventSettings } from "@/app/actions/event/settings";

async function dormantEvent() {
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
    },
  });
  const rsvps = await Promise.all(
    ["Alice", "Bob"].map((guestName) =>
      db.rSVP.create({ data: { eventId: event.id, guestName, status: "GOING" } })
    )
  );
  m.session.mockResolvedValue({ userId: host.id, email: host.email, role: "HOST" });
  return { event, rsvps };
}

beforeEach(async () => {
  await truncateAll();
  vi.clearAllMocks();
});

describe("#982 §2: turning RSVPs back on during the dormant cleanup", () => {
  it("keeps the RSVPs when RSVPs were turned on before the cleanup could delete them", async () => {
    const { event } = await dormantEvent();
    // A settings save that has turned RSVPs on but not yet committed.
    const toggle = await holdTransaction(`UPDATE "Event" SET "rsvpEnabled" = true WHERE id = $1`, [
      event.id,
    ]);

    const cleanup = deleteDormantRsvps(event.id);
    await waitForLockWaiters(); // The cleanup waits for the event row.
    await toggle.release();

    await expect(cleanup).resolves.toEqual({
      success: false,
      error: "Turn off Collect RSVPs before deleting dormant RSVPs.",
    });
    expect(await db.rSVP.count({ where: { eventId: event.id } })).toBe(2);
  });

  it("makes turning RSVPs on wait until the cleanup has finished", async () => {
    const { event, rsvps } = await dormantEvent();
    // Pause the cleanup after it has locked the event row: it waits to delete Alice.
    const rsvpLock = await holdTransaction(`SELECT id FROM "RSVP" WHERE id = $1 FOR UPDATE`, [
      rsvps[0].id,
    ]);
    const cleanup = deleteDormantRsvps(event.id);
    await waitForLockWaiters(1);

    const toggle = saveEventSettings(event.id, { rsvpEnabled: true });
    await waitForLockWaiters(2); // The settings save waits for the cleanup's lock.
    await rsvpLock.release();

    await expect(cleanup).resolves.toEqual({ success: true, count: 2 });
    await expect(toggle).resolves.toEqual({ success: true });
    expect(await db.rSVP.count({ where: { eventId: event.id } })).toBe(0);
    const saved = await db.event.findUniqueOrThrow({ where: { id: event.id } });
    expect(saved.rsvpEnabled).toBe(true);
  });
});
