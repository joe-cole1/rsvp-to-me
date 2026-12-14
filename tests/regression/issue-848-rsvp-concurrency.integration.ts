// #848 root cause: the Redis capacity lock expired or ran unlocked on failure;
// mocked lock tests never exercised two real DB writers. Use real transactions.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "@/tests/integration/helpers/db";
import { createGuestRsvp, updateGuestRsvp } from "@/lib/rsvp-service";
import { AddRsvpSchema, UpdateRsvpSchema } from "@/lib/schemas";
import { notifyRsvp, notifyHostAlert } from "@/lib/notifications/service";
import { logActivity } from "@/lib/activity";
import { withEventCapacityLock } from "@/lib/capacityLock";
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/session-user", () => ({ getSessionUser: async () => null }));
vi.mock("@/lib/notifications/service", () => ({
  notifyRsvp: vi.fn().mockResolvedValue(undefined),
  notifyHostAlert: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/activity", () => ({ logActivity: vi.fn().mockResolvedValue(undefined) }));
beforeEach(async () => {
  await truncateAll();
  vi.clearAllMocks();
});
async function seed(overrides = {}) {
  const host = await db.user.create({
    data: { email: "host@test.com", name: "Host", role: "HOST" },
  });
  return db.event.create({
    data: {
      hostId: host.id,
      slug: "party",
      title: "Party",
      visibility: "PUBLIC",
      status: "PUBLISHED",
      startAt: new Date("2099-01-01"),
      capacity: 1,
      ...overrides,
    },
  });
}
function add(eventId: string, guestName: string) {
  return createGuestRsvp(AddRsvpSchema.parse({ eventId, guestName, status: "GOING" }));
}
function edit(token: string) {
  return updateGuestRsvp(token, UpdateRsvpSchema.parse({ status: "GOING" }));
}
async function invited(eventId: string, phone = "+15551234567") {
  const rsvp = await db.rSVP.create({
    data: {
      eventId,
      guestName: "Invitee",
      guestPhone: phone,
      contacts: { create: { channel: "sms", destination: phone } },
      status: "INVITED",
      responded: false,
    },
  });
  await db.invitation.create({ data: { eventId, rsvpId: rsvp.id, sentTo: phone, channel: "SMS" } });
  return rsvp;
}
describe("#848: real concurrent RSVP writes without Redis", () => {
  it("waits beyond the former Redis retry window and validates rules after acquisition", async () => {
    const event = await seed();
    let release!: () => void;
    let ready!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const acquired = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const holder = withEventCapacityLock(event.id, async () => {
      ready();
      await held;
    });
    await acquired;
    let finished = false;
    const submission = add(event.id, "Waiting guest").then((result) => {
      finished = true;
      return result;
    });
    try {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      expect(finished).toBe(false);
      await db.event.update({
        where: { id: event.id },
        data: { rsvpDeadline: new Date("2000-01-01") },
      });
    } finally {
      release();
    }
    await holder;
    expect(await submission).toMatchObject({ success: false, reason: "deadlinePassed" });
    expect(await db.rSVP.count({ where: { eventId: event.id } })).toBe(0);
  });

  it("admits exactly one of eight concurrent new submissions for the last seat", async () => {
    const event = await seed();
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => add(event.id, `Guest ${i}`))
    );
    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(results.filter((r) => !r.success && r.reason === "atCapacity")).toHaveLength(7);
    expect(await db.rSVP.count({ where: { eventId: event.id, status: "GOING" } })).toBe(1);
  });
  it("serializes an edit and new submission competing for one seat", async () => {
    const event = await seed();
    const existing = await db.rSVP.create({
      data: { eventId: event.id, guestName: "Maybe", status: "MAYBE" },
    });
    const results = await Promise.all([edit(existing.editToken), add(event.id, "New")]);
    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(await db.rSVP.count({ where: { eventId: event.id, status: "GOING" } })).toBe(1);
  });
  it("rereads an already-admitted RSVP so simultaneous edits do not reject its held seat", async () => {
    const event = await seed();
    const existing = await invited(event.id);
    const results = await Promise.all([edit(existing.editToken), edit(existing.editToken)]);
    expect(results.every((r) => r.success)).toBe(true);
    await vi.waitFor(() => expect(notifyRsvp).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(notifyHostAlert).toHaveBeenCalledTimes(1));
    expect(vi.mocked(logActivity).mock.calls.filter((c) => c[1] === "rsvp_new")).toHaveLength(1);
  });
});
