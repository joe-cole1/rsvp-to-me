// Issue #1003 (task 62154a19) — linkRsvpsToUser() and getDashboardInvites()
// reassigned and exposed RSVPs already owned by another account.
//
// Root cause: linkRsvpsToUser() matched `{ userId: { not: userId } }` and
// getDashboardInvites() matched `guestEmail`/`guestPhone` without requiring
// `userId: null`. When Account A owned an RSVP whose guest contact later
// matched Account B (via EMAIL_CHANGE / PHONE_CHANGE or a dual-contact public
// RSVP where Account A was upserted by email only), Account B signing in
// reassigned `RSVP.userId` to B or received Account A's secret `editToken` on
// `/dashboard`.
//
// Fix: restrict contact matching in both `linkRsvpsToUser()` and
// `getDashboardInvites()` to `userId: null`, while continuing to link and
// surface unowned (`userId: null`) RSVPs and keeping Account A's owned RSVPs
// visible to Account A.

import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";

type UserRow = { id: string; email: string | null; phone: string | null };
type EventRow = {
  id: string;
  slug: string;
  title: string;
  hostId: string;
  startAt: Date;
  timezone: string;
  status: string;
  rsvpEnabled: boolean;
  rsvpDeadline: Date | null;
  hostDisplayName: string | null;
  theme: null;
  coHosts: never[];
  host: { name: string | null; email: string | null; avatarUrl: string | null };
  _count: { comments: number };
};
type RsvpRow = {
  id: string;
  eventId: string;
  userId: string | null;
  guestName: string;
  guestEmail: string | null;
  guestPhone: string | null;
  editToken: string;
  status: string;
  approved: boolean;
};

const store = vi.hoisted(() => ({
  users: [] as UserRow[],
  events: [] as EventRow[],
  rsvps: [] as RsvpRow[],
  session: null as { userId: string; email: string; role: string } | null,
}));

function matchesWhere(row: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === "AND" && Array.isArray(cond)) {
      return cond.every((sub) => matchesWhere(row, sub as Record<string, unknown>));
    }
    if (key === "OR" && Array.isArray(cond)) {
      return cond.some((sub) => matchesWhere(row, sub as Record<string, unknown>));
    }
    if (key === "event" && cond && typeof cond === "object") {
      const ev = store.events.find((e) => e.id === row.eventId);
      if (!ev) return false;
      return matchesWhere(
        ev as unknown as Record<string, unknown>,
        cond as Record<string, unknown>
      );
    }
    if (key === "contacts")
      return [
        ["email", row.guestEmail],
        ["sms", row.guestPhone],
      ].some(
        ([channel, destination]) =>
          destination &&
          matchesWhere({ channel, destination }, (cond as { some: Record<string, unknown> }).some)
      );
    const val = row[key];
    if (cond === null || typeof cond !== "object" || cond instanceof Date) {
      return val === cond;
    }
    const op = cond as Record<string, unknown>;
    if ("in" in op && Array.isArray(op.in)) {
      return op.in.includes(val);
    }
    if ("not" in op) {
      return val !== op.not;
    }
    return false;
  });
}

vi.mock("@/lib/db", () => ({
  db: {
    user: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        store.users.find((u) => u.id === where.id) ?? null,
    },
    rSVP: {
      updateMany: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: { userId: string | null };
      }) => {
        let count = 0;
        for (const rsvp of store.rsvps) {
          if (matchesWhere(rsvp as unknown as Record<string, unknown>, where)) {
            rsvp.userId = data.userId;
            count += 1;
          }
        }
        return { count };
      },
      findMany: async ({ where }: { where: Record<string, unknown> }) =>
        store.rsvps
          .filter((rsvp) => matchesWhere(rsvp as unknown as Record<string, unknown>, where))
          .map((rsvp) => {
            const ev = store.events.find((e) => e.id === rsvp.eventId)!;
            const siblingRsvps = store.rsvps
              .filter((other) => other.eventId === ev.id)
              .map((other) => ({ status: other.status, approved: other.approved }));
            return {
              ...rsvp,
              event: { ...ev, rsvps: siblingRsvps },
            };
          }),
    },
    event: {
      findMany: async () => [],
    },
    systemConfig: {
      findUnique: async () => null,
    },
  },
}));

vi.mock("@/lib/session", () => ({
  getSession: async () => store.session,
  createSession: vi.fn(),
}));
vi.mock("@/lib/notifications/lifecycle", () => ({
  retireChangedAccountConnection: vi.fn(),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: vi.fn(), set: vi.fn() }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { linkRsvpsToUser } from "@/lib/auth";
import { getDashboardInvites } from "@/app/actions/event/dashboard";

function makeEvent(id: string, slug: string): EventRow {
  return {
    id,
    slug,
    title: `Event ${id}`,
    hostId: "host-1",
    startAt: new Date("2030-06-01T18:00:00Z"),
    timezone: "America/New_York",
    status: "PUBLISHED",
    rsvpEnabled: true,
    rsvpDeadline: null,
    hostDisplayName: null,
    theme: null,
    coHosts: [],
    host: { name: "Host", email: "host@example.test", avatarUrl: null },
    _count: { comments: 0 },
  };
}

beforeEach(() => {
  store.users = [
    { id: "user-a", email: "alice-new@example.test", phone: "+15550002222" },
    { id: "user-b", email: "SHARED@example.test", phone: "+1 (555) 123-4567" },
  ];
  store.events = [
    makeEvent("evt-owned-email", "owned-email"),
    makeEvent("evt-owned-phone", "owned-phone"),
    makeEvent("evt-unowned-email", "unowned-email"),
    makeEvent("evt-unowned-phone", "unowned-phone"),
  ];
  store.rsvps = [
    {
      id: "rsvp-a-email",
      eventId: "evt-owned-email",
      userId: "user-a",
      guestName: "Alice",
      guestEmail: "shared@example.test",
      guestPhone: null,
      editToken: "secret-edit-token-a-email",
      status: "GOING",
      approved: true,
    },
    {
      id: "rsvp-a-phone",
      eventId: "evt-owned-phone",
      userId: "user-a",
      guestName: "Alice Phone",
      guestEmail: null,
      guestPhone: "+15551234567",
      editToken: "secret-edit-token-a-phone",
      status: "GOING",
      approved: true,
    },
    {
      id: "rsvp-unowned-email",
      eventId: "evt-unowned-email",
      userId: null,
      guestName: "Unowned Email",
      guestEmail: "shared@example.test",
      guestPhone: null,
      editToken: "unowned-token-email",
      status: "INVITED",
      approved: true,
    },
    {
      id: "rsvp-unowned-phone",
      eventId: "evt-unowned-phone",
      userId: null,
      guestName: "Unowned Phone",
      guestEmail: null,
      guestPhone: "+15551234567",
      editToken: "unowned-token-phone",
      status: "INVITED",
      approved: true,
    },
  ];
  store.session = null;
});

describe("#1003 cross-account RSVP ownership and dashboard guard", () => {
  it("does not leak Account A's owned RSVPs or editTokens on Account B's dashboard before linking", async () => {
    store.session = { userId: "user-b", email: "shared@example.test", role: "GUEST" };

    const invites = await getDashboardInvites();

    expect(invites.map((i) => i.id)).toEqual(["evt-unowned-email", "evt-unowned-phone"]);
    expect(invites.map((i) => i.userRsvpEditToken)).toEqual([
      "unowned-token-email",
      "unowned-token-phone",
    ]);
    expect(invites.some((i) => i.userRsvpEditToken.startsWith("secret-edit-token-a"))).toBe(false);
  });

  it("never reassigns Account A's owned RSVPs when Account B signs in, while linking unowned matches", async () => {
    await linkRsvpsToUser("user-b");

    expect(store.rsvps.find((r) => r.id === "rsvp-a-email")?.userId).toBe("user-a");
    expect(store.rsvps.find((r) => r.id === "rsvp-a-phone")?.userId).toBe("user-a");
    expect(store.rsvps.find((r) => r.id === "rsvp-unowned-email")?.userId).toBe("user-b");
    expect(store.rsvps.find((r) => r.id === "rsvp-unowned-phone")?.userId).toBe("user-b");

    store.session = { userId: "user-b", email: "shared@example.test", role: "GUEST" };
    const invitesB = await getDashboardInvites();
    expect(invitesB.map((i) => i.id)).toEqual(["evt-unowned-email", "evt-unowned-phone"]);
  });

  it("retains Account A's dashboard access to its own RSVPs after changing email and phone", async () => {
    await linkRsvpsToUser("user-b");

    store.session = { userId: "user-a", email: "alice-new@example.test", role: "GUEST" };
    const invitesA = await getDashboardInvites();

    expect(invitesA.map((i) => i.id)).toEqual(["evt-owned-email", "evt-owned-phone"]);
    expect(invitesA.map((i) => i.userRsvpEditToken)).toEqual([
      "secret-edit-token-a-email",
      "secret-edit-token-a-phone",
    ]);
  });
});
