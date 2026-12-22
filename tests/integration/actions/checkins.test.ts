// Door check-in relies on the unique CheckIn.rsvpId index and the per-contact
// advisory lock. The mocked suite in tests/actions/checkins.test.ts cannot show
// either working, so these cases run the real actions against PostgreSQL.
import "@/tests/helpers/english-request-locale";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdTransaction, waitForLockWaiters } from "../helpers/concurrency";
import { db, truncateAll } from "../helpers/db";

const m = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("@/lib/session", () => ({ getSession: m.session }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { addWalkIn, checkInRsvp, undoCheckIn } from "@/app/actions/event/checkins";

async function signIn(name: string) {
  const user = await db.user.create({
    data: { name, email: `${name.toLowerCase()}@example.test`, role: "HOST" },
  });
  m.session.mockResolvedValue({ userId: user.id, email: user.email, role: user.role });
  return user;
}

async function fixture() {
  const host = await signIn("Host");
  const event = await db.event.create({
    data: {
      title: "Party",
      slug: "door-check-in",
      hostId: host.id,
      startAt: new Date("2099-01-01T12:00:00Z"),
      status: "PUBLISHED",
    },
  });
  const rsvp = await db.rSVP.create({
    data: {
      eventId: event.id,
      guestName: "Ada",
      guestEmail: "ada@example.test",
      status: "INVITED",
      responded: false,
      approved: false,
      contacts: { create: { channel: "email", destination: "ada@example.test" } },
    },
  });
  return { host, event, rsvp };
}

/** Activity rows are written in the background, after the action returns. */
const expectActivity = (eventId: string, types: string[]) =>
  vi.waitFor(async () => {
    const rows = await db.activityEvent.findMany({ where: { eventId } });
    expect(rows.map((row) => row.type).sort()).toEqual([...types].sort());
  });

beforeEach(async () => {
  await truncateAll();
  vi.clearAllMocks();
  vi.stubEnv("TURNSTILE_SITE_KEY", "");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("door check-in with PostgreSQL", () => {
  it("checks a guest in once and reports a repeat without changing the record", async () => {
    const { event, rsvp } = await fixture();
    const first = await checkInRsvp(rsvp.id);
    expect(first).toMatchObject({
      alreadyCheckedIn: false,
      checkIn: { eventId: event.id, rsvpId: rsvp.id, checkedInBy: "host@example.test" },
    });
    expect(await checkInRsvp(rsvp.id)).toEqual({ ...first, alreadyCheckedIn: true });
    expect(await db.checkIn.findMany()).toEqual([first.checkIn]);
    await expectActivity(event.id, ["check_in"]);
  });

  it("returns the winner's record when another door commits the same check-in first", async () => {
    const { event, rsvp } = await fixture();
    // The other door has inserted but not committed: this action sees no
    // check-in, inserts its own, and waits on the unique index.
    const otherDoor = await holdTransaction(
      `INSERT INTO "CheckIn" (id, "eventId", "rsvpId", "checkedInBy") VALUES ($1, $2, $3, $4)`,
      [randomUUID(), event.id, rsvp.id, "other@example.test"]
    );
    const pending = checkInRsvp(rsvp.id);
    pending.catch(() => {});
    try {
      await waitForLockWaiters();
    } finally {
      await otherDoor.release();
    }
    expect(await pending).toMatchObject({
      success: true,
      alreadyCheckedIn: true,
      checkIn: { checkedInBy: "other@example.test" },
    });
    expect(await db.checkIn.count()).toBe(1);
  });

  it("undoes a check-in, tolerates a second undo, and allows checking in again", async () => {
    const { event, rsvp } = await fixture();
    await checkInRsvp(rsvp.id);
    expect(await undoCheckIn(rsvp.id)).toEqual({ success: true, wasCheckedIn: true });
    expect(await db.checkIn.count()).toBe(0);
    expect(await undoCheckIn(rsvp.id)).toEqual({ success: true, wasCheckedIn: false });
    expect(await checkInRsvp(rsvp.id)).toMatchObject({ alreadyCheckedIn: false });
    expect(await db.checkIn.count()).toBe(1);
    await expectActivity(event.id, ["check_in", "check_in_undo", "check_in"]);
  });

  it("refuses another host without changing the check-in", async () => {
    const { event, rsvp } = await fixture();
    await checkInRsvp(rsvp.id);
    await signIn("Outsider");
    await expect(undoCheckIn(rsvp.id)).rejects.toThrow("Forbidden");
    await expect(checkInRsvp(rsvp.id)).rejects.toThrow("Forbidden");
    await expect(
      addWalkIn({ eventId: event.id, guestName: "Sam", totalPartySize: 1 })
    ).rejects.toThrow("Forbidden");
    expect(await db.checkIn.count()).toBe(1);
    expect(await db.rSVP.count()).toBe(1);
  });
});

describe("walk-ins with PostgreSQL", () => {
  it("adds the whole party as an approved, checked-in RSVP with its contact", async () => {
    const { event } = await fixture();
    const result = await addWalkIn({
      eventId: event.id,
      guestName: "Sam",
      totalPartySize: 3,
      guestEmail: "Sam@Example.test",
    });
    expect(result).toMatchObject({ success: true, kind: "created" });
    const row = await db.rSVP.findFirstOrThrow({
      where: { guestName: "Sam" },
      include: { checkIn: true, contacts: true, user: true },
    });
    expect(row).toMatchObject({
      status: "GOING",
      responded: true,
      approved: true,
      plusOneCount: 2,
      checkIn: { eventId: event.id, checkedInBy: "host@example.test" },
      contacts: [{ channel: "email", destination: "sam@example.test" }],
      user: { email: "sam@example.test" },
    });
    await expectActivity(event.id, ["walk_in"]);
  });

  it("checks in the matching RSVP instead of adding a duplicate", async () => {
    const { event, rsvp } = await fixture();
    const walkIn = {
      eventId: event.id,
      guestName: "Ada at the door",
      totalPartySize: 1,
      guestEmail: "ada@example.test",
    };
    const matched = { kind: "existing", rsvpId: rsvp.id, guestName: "Ada", status: "INVITED" };
    expect(await addWalkIn(walkIn)).toMatchObject({ ...matched, alreadyCheckedIn: false });
    expect(await addWalkIn(walkIn)).toMatchObject({ ...matched, alreadyCheckedIn: true });
    expect(await db.rSVP.count()).toBe(1);
    expect(await db.checkIn.count()).toBe(1);
    await expectActivity(event.id, ["check_in"]);
  });

  it("adds one RSVP when two doors submit the same new contact together", async () => {
    const { event } = await fixture();
    // Stop account creation so both submissions overlap: one waits on this lock
    // after finding no match, the other on the contact lock the first one holds.
    const gate = await holdTransaction(`LOCK TABLE "User" IN SHARE ROW EXCLUSIVE MODE`);
    const submissions = ["Door one", "Door two"].map((guestName) =>
      addWalkIn({
        eventId: event.id,
        guestName,
        totalPartySize: 1,
        guestEmail: "sam@example.test",
      })
    );
    const settled = Promise.allSettled(submissions);
    try {
      await waitForLockWaiters(2);
    } finally {
      await gate.release();
    }
    const results = (await settled).map((r) =>
      r.status === "fulfilled" && r.value.success ? r.value.kind : r
    );
    expect(results.sort()).toEqual(["created", "existing"]);
    expect(await db.rSVP.count({ where: { guestEmail: "sam@example.test" } })).toBe(1);
    expect(await db.checkIn.count()).toBe(1);
  });
});
