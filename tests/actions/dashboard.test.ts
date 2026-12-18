import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Hoist all mock functions so vi.mock factories can reference them ──────────

const {
  mockEventFindMany,
  mockActivityFindMany,
  mockGetSession,
  mockUserFindUnique,
  mockRsvpFindMany,
  mockRsvpGroupBy,
} = vi.hoisted(() => ({
  mockEventFindMany: vi.fn(),
  mockActivityFindMany: vi.fn(),
  mockGetSession: vi.fn(),
  mockUserFindUnique: vi.fn(),
  mockRsvpFindMany: vi.fn(),
  mockRsvpGroupBy: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    event: { findMany: mockEventFindMany },
    activityEvent: { findMany: mockActivityFindMany },
    user: { findUnique: mockUserFindUnique },
    rSVP: { findMany: mockRsvpFindMany, groupBy: mockRsvpGroupBy },
  },
}));

vi.mock("@/lib/session", () => ({ getSession: mockGetSession }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { getDashboardEvents, getDashboardActivity, getDashboardInvites } from "@/app/actions/event";

const USER_ID = "user-1";
const OTHER_HOST_ID = "host-2";

function asUser() {
  mockGetSession.mockResolvedValue({ userId: USER_ID, email: "user@example.com" });
}

function makeEvent(
  overrides: Partial<{
    id: string;
    slug: string;
    title: string;
    startAt: Date;
    status: string;
    hostId: string;
    rsvps: { status: string; approved: boolean }[];
    coHosts: ReturnType<typeof makeCoHost>[];
    theme: { accentColor: string } | null;
  }> = {}
) {
  return {
    id: "e1",
    slug: "test-event",
    title: "Test Event",
    startAt: new Date("2026-08-01T18:00:00Z"),
    timezone: "America/New_York",
    status: "PUBLISHED",
    hostId: USER_ID,
    rsvps: [],
    coHosts: [],
    theme: null,
    _count: { comments: 0 },
    ...overrides,
  };
}

function makeCoHost(id: string, displayName: string | null = null, name: string | null = null) {
  return { displayName, user: { id, name, email: `${id}@example.com`, avatarUrl: null } };
}

type EventFixture = ReturnType<typeof makeEvent>;

/** PostgreSQL's RSVP counts for the fixtures: one row per event, status and approval. */
function countRsvps(events: EventFixture[]) {
  const groups = new Map<string, object & { _count: { _all: number } }>();
  for (const { id, rsvps } of events)
    for (const { status, approved } of rsvps) {
      const key = `${id}:${status}:${approved}`;
      const group = groups.get(key) ?? { eventId: id, status, approved, _count: { _all: 0 } };
      group._count._all += 1;
      groups.set(key, group);
    }
  mockRsvpGroupBy.mockResolvedValue([...groups.values()]);
}

function seedEvents(events: EventFixture[]) {
  mockEventFindMany.mockResolvedValue(events);
  countRsvps(events);
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ── getDashboardEvents ─────────────────────────────────────────────────────────

describe("getDashboardEvents", () => {
  it("returns empty array when no session", async () => {
    mockGetSession.mockResolvedValue(null);
    const result = await getDashboardEvents();
    expect(result).toEqual([]);
    expect(mockEventFindMany).not.toHaveBeenCalled();
  });

  it("queries events by hostId OR cohost membership", async () => {
    asUser();
    mockEventFindMany.mockResolvedValue([]);
    await getDashboardEvents();
    expect(mockEventFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: { not: "DELETED" },
          OR: [{ hostId: USER_ID }, { coHosts: { some: { userId: USER_ID } } }],
        },
      })
    );
  });

  it("orders events by startAt descending", async () => {
    asUser();
    mockEventFindMany.mockResolvedValue([]);
    await getDashboardEvents();
    expect(mockEventFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: { startAt: "desc" },
      })
    );
  });

  it("returns empty array when user has no events", async () => {
    asUser();
    mockEventFindMany.mockResolvedValue([]);
    const result = await getDashboardEvents();
    expect(result).toEqual([]);
  });

  it("computes going count from approved GOING rsvps", async () => {
    asUser();
    seedEvents([
      makeEvent({
        rsvps: [
          { status: "GOING", approved: true },
          { status: "GOING", approved: true },
          { status: "MAYBE", approved: true },
        ],
      }),
    ]);
    const [event] = await getDashboardEvents();
    expect(event.going).toBe(2);
  });

  it("computes maybe count from approved MAYBE rsvps", async () => {
    asUser();
    seedEvents([
      makeEvent({
        rsvps: [
          { status: "MAYBE", approved: true },
          { status: "MAYBE", approved: true },
          { status: "GOING", approved: true },
        ],
      }),
    ]);
    const [event] = await getDashboardEvents();
    expect(event.maybe).toBe(2);
  });

  it("computes pending count from unapproved rsvps regardless of status", async () => {
    asUser();
    seedEvents([
      makeEvent({
        rsvps: [
          { status: "GOING", approved: false },
          { status: "MAYBE", approved: false },
          { status: "GOING", approved: true },
        ],
      }),
    ]);
    const [event] = await getDashboardEvents();
    expect(event.pending).toBe(2);
  });

  it("marks event as isCohost=false when user is the host", async () => {
    asUser();
    seedEvents([makeEvent({ hostId: USER_ID })]);
    const [event] = await getDashboardEvents();
    expect(event.isCohost).toBe(false);
  });

  it("marks event as isCohost=true when user is a co-host", async () => {
    asUser();
    seedEvents([
      makeEvent({
        hostId: OTHER_HOST_ID,
        coHosts: [makeCoHost(USER_ID)],
      }),
    ]);
    const [event] = await getDashboardEvents();
    expect(event.isCohost).toBe(true);
  });

  it("passes through theme and basic event fields", async () => {
    asUser();
    const startAt = new Date("2026-12-25T20:00:00Z");
    seedEvents([
      makeEvent({
        id: "ev-42",
        slug: "xmas-party",
        title: "Xmas Party",
        startAt,
        status: "PUBLISHED",
        theme: { accentColor: "#ff0000" },
      }),
    ]);
    const [event] = await getDashboardEvents();
    expect(event.id).toBe("ev-42");
    expect(event.slug).toBe("xmas-party");
    expect(event.title).toBe("Xmas Party");
    expect(event.startAt).toBe(startAt);
    expect(event.status).toBe("PUBLISHED");
    expect(event.theme).toEqual({ accentColor: "#ff0000" });
  });

  it("handles event with null theme", async () => {
    asUser();
    seedEvents([makeEvent({ theme: null })]);
    const [event] = await getDashboardEvents();
    expect(event.theme).toBeNull();
  });

  it("returns multiple events preserving order from query", async () => {
    asUser();
    const d1 = new Date("2026-09-01");
    const d2 = new Date("2026-08-01");
    seedEvents([
      makeEvent({ id: "e1", slug: "e1", startAt: d1 }),
      makeEvent({ id: "e2", slug: "e2", startAt: d2 }),
    ]);
    const result = await getDashboardEvents();
    expect(result).toHaveLength(2);
    expect(result[0].id).toBe("e1");
    expect(result[1].id).toBe("e2");
  });
});

// ── getDashboardActivity ───────────────────────────────────────────────────────

describe("getDashboardActivity", () => {
  it("returns empty array when no session", async () => {
    mockGetSession.mockResolvedValue(null);
    const result = await getDashboardActivity(["e1"]);
    expect(result).toEqual([]);
    expect(mockActivityFindMany).not.toHaveBeenCalled();
  });

  it("returns empty array when eventIds list is empty", async () => {
    asUser();
    const result = await getDashboardActivity([]);
    expect(result).toEqual([]);
    expect(mockActivityFindMany).not.toHaveBeenCalled();
  });

  it("queries activityEvents by eventIds and orders them", async () => {
    asUser();
    mockActivityFindMany.mockResolvedValue([]);
    await getDashboardActivity(["e1", "e2"]);
    expect(mockActivityFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          eventId: { in: ["e1", "e2"] },
        },
        orderBy: { createdAt: "desc" },
        include: {
          event: {
            select: {
              title: true,
              slug: true,
            },
          },
          poll: { select: { hideVoters: true } },
        },
      })
    );
  });

  // #980: the dashboard ships the same projected rows as the event page.
  it("ships only public fields and hides anonymous-poll actors from guests", async () => {
    asUser();
    mockEventFindMany.mockResolvedValue([
      { id: "e1", hostId: "someone-else", guestListVis: "ALL", coHosts: [] },
    ]);
    const createdAt = new Date("2026-12-01T12:00:00Z");
    const row = (id: string, type: string, hideVoters: boolean | null) => ({
      id,
      eventId: "e1",
      type,
      actorName: "Secret Voter",
      detail: `${type} detail`,
      createdAt,
      pollId: hideVoters === null ? null : "poll-1",
      poll: hideVoters === null ? null : { hideVoters },
      event: { title: "Party", slug: "party" },
    });
    mockActivityFindMany.mockResolvedValue([
      row("vote-hidden", "poll_vote", true),
      row("vote-visible", "poll_vote", false),
      row("option-hidden", "poll_option_add", true),
      row("vote-legacy", "poll_vote_retracted", null),
    ]);
    const result = await getDashboardActivity(["e1"]);
    expect(result).toEqual([
      {
        id: "vote-visible",
        eventId: "e1",
        type: "poll_vote",
        actorName: "Secret Voter",
        detail: "poll_vote detail",
        createdAt,
        event: { title: "Party", slug: "party" },
      },
      {
        id: "option-hidden",
        eventId: "e1",
        type: "poll_option_add",
        actorName: null,
        detail: "poll_option_add detail",
        createdAt,
        event: { title: "Party", slug: "party" },
      },
    ]);
  });
});

describe("getDashboardInvites", () => {
  it("returns empty array when no session", async () => {
    mockGetSession.mockResolvedValue(null);
    const result = await getDashboardInvites();
    expect(result).toEqual([]);
  });

  it("requires ownership regardless of guestEmail matching session email", async () => {
    asUser();
    mockUserFindUnique.mockResolvedValue({ id: USER_ID, email: "user@example.com", phone: null });
    mockRsvpFindMany.mockResolvedValue([]);

    await getDashboardInvites();
    expect(mockRsvpFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: USER_ID,
        }),
      })
    );
  });

  it("requires ownership regardless of normalized guestPhone matching session phone", async () => {
    asUser();
    mockUserFindUnique.mockResolvedValue({
      id: USER_ID,
      email: null,
      phone: " (555) 123-4567 ",
    });
    mockRsvpFindMany.mockResolvedValue([]);

    await getDashboardInvites();
    expect(mockRsvpFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          userId: USER_ID,
        }),
      })
    );
  });

  it("builds invite cards like event cards, with the caller's own RSVP", async () => {
    asUser();
    const event = makeEvent({
      hostId: OTHER_HOST_ID,
      rsvps: [
        { status: "GOING", approved: true },
        { status: "GOING", approved: true },
        { status: "MAYBE", approved: true },
        { status: "NO", approved: true },
        { status: "INVITED", approved: true },
        { status: "NO", approved: false },
      ],
      coHosts: [
        makeCoHost("c1", "Shown Name", "Real Name"),
        makeCoHost("c2", null, "Real Name"),
        makeCoHost("c3"),
      ],
    });
    mockRsvpFindMany.mockResolvedValue([{ status: "MAYBE", editToken: "mine", event }]);
    countRsvps([event]);

    const [invite] = await getDashboardInvites();
    expect(invite).toMatchObject({
      going: 2,
      maybe: 1,
      pending: 1,
      isCohost: false,
      userRsvpStatus: "MAYBE",
      userRsvpEditToken: "mine",
    });
    expect(invite.coHosts?.map(({ name }) => name)).toEqual(["Shown Name", "Real Name", "c3"]);
  });
});
