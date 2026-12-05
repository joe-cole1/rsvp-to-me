// Issue #979 — event access rules were applied inconsistently across guest entry points.
//
// Root cause: each entry point carried its own copy of the event-page gate.
//   1. `/e/[slug]/calendar.ics` did not select `Event.rsvpEnabled`, so
//      `resolveEventAccess` treated every event as RSVP-enabled and a dormant
//      RSVP token or account on a PRIVATE info-only event still downloaded the
//      calendar file. It also served cancelled events, which the page 404s.
//   2. Votes and write-ins on RSVP-required polls, and potluck claims, never
//      checked publication or the access gate: an RSVP token stood in for it, so
//      a cancelled or password-protected event still accepted participation.
//   3. Comments had their own inline copy of the rule.
//
// Fix: `GateEvent.rsvpEnabled` is required, and `canGuestParticipate` in
// `lib/eventAccess.ts` is the one rule (published + `resolveEventAccess`
// granted) for every guest action that adds participation. Removing your own
// vote or claim needs only proof of ownership (decided owner-cleanup rule), on
// any event except a DELETED one.
//
// This suite runs the real `resolveEventAccess` against an in-memory store and
// checks every entry point for every kind of event and viewer.

import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
type Session = { userId: string; email: string; role: "GUEST" | "HOST" | "ADMIN" };

const h = vi.hoisted(() => ({
  event: {} as Record<string, unknown>,
  rsvps: [] as Record<string, unknown>[],
  claims: [] as Record<string, unknown>[],
  session: null as null | { userId: string; email: string; role: "GUEST" | "HOST" | "ADMIN" },
  writes: {
    voteCreate: vi.fn(),
    voteDelete: vi.fn(),
    optionCreate: vi.fn(),
    claimCreate: vi.fn(),
    claimDelete: vi.fn(),
    commentCreate: vi.fn(),
  },
}));

function matches(row: Row, where: Row) {
  return Object.entries(where).every(([key, value]) => row[key] === value);
}

vi.mock("@/lib/db", () => {
  const POLLS: Record<string, Row> = {
    "poll-open": { requireRsvp: false },
    "poll-rsvp": { requireRsvp: true },
  };
  const client = {
    $executeRaw: vi.fn(),
    event: { findUnique: async () => h.event },
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        name: `User ${where.id}`,
        email: `${where.id}@example.test`,
        role: "GUEST",
      }),
    },
    rSVP: {
      findFirst: async ({ where }: { where: Row }) =>
        h.rsvps.find((rsvp) => matches(rsvp, where)) ?? null,
      findMany: async ({ where }: { where: Row }) => h.rsvps.filter((rsvp) => matches(rsvp, where)),
    },
    poll: {
      findUnique: async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        eventId: h.event.id,
        question: "Which day?",
        multiChoice: false,
        allowGuestsToAdd: true,
        locked: false,
        hideVoters: false,
        ...POLLS[where.id],
        event: h.event,
      }),
    },
    pollOption: {
      findUnique: async () => ({ id: "opt-1", text: "Saturday" }),
      findFirst: async () => null,
      create: async (args: unknown) => {
        h.writes.optionCreate(args);
        return { id: "opt-new" };
      },
    },
    pollVote: {
      findMany: async () => [{ voterName: "Alice" }],
      create: async (args: unknown) => h.writes.voteCreate(args),
      deleteMany: async (args: unknown) => {
        h.writes.voteDelete(args);
        return { count: 1 };
      },
    },
    potluckItem: {
      findUnique: async () => ({
        id: "item-1",
        eventId: h.event.id,
        label: "Lemonade",
        quantity: 5,
        claims: h.claims,
        event: h.event,
      }),
    },
    potluckClaim: {
      create: async (args: unknown) => {
        h.writes.claimCreate(args);
        return { id: "claim-new" };
      },
      delete: async (args: unknown) => h.writes.claimDelete(args),
    },
    comment: {
      create: async (args: unknown) => {
        h.writes.commentCreate(args);
        return { id: "comment-new" };
      },
      findFirst: async () => null,
    },
    activityEvent: { create: async () => ({ id: "activity" }) },
  };
  return { db: { ...client, $transaction: async (cb: (tx: unknown) => unknown) => cb(client) } };
});
vi.mock("@/lib/session", () => ({ getSession: async () => h.session }));
vi.mock("@/lib/session-user", () => ({
  getSessionUser: async () =>
    h.session
      ? {
          id: h.session.userId,
          email: h.session.email,
          name: null,
          avatarUrl: null,
          preferredLocale: null,
          role: h.session.role,
        }
      : null,
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: vi.fn() }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: vi.fn() }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: async () => ({ success: true }) }));
vi.mock("@/lib/clientIp", () => ({
  isTrustedIpConfigured: () => false,
  getClientIp: async () => "127.0.0.1",
}));

import { GET as calendarGet } from "@/app/e/[slug]/calendar.ics/route";
import { addPollOption, castVote } from "@/app/actions/event/polls";
import { claimPotluckItem, unclaimPotluckItem } from "@/app/actions/event/potluck";
import { addComment } from "@/app/actions/event/comments";

const EVENT_ID = "event-979";
const SLUG = "garden-party";
const HOST = "host-user";
const COHOST = "cohost-user";
const ALICE = "alice-user";

const baseEvent = {
  id: EVENT_ID,
  slug: SLUG,
  title: "Garden Party",
  description: null,
  startAt: new Date("2099-06-01T18:00:00Z"),
  endAt: null,
  locationName: "Back garden",
  locationAddress: null,
  virtualUrl: null,
  status: "PUBLISHED",
  visibility: "PUBLIC",
  passwordHash: null,
  rsvpEnabled: true,
  commentsEnabled: true,
  hostId: HOST,
  coHosts: [{ userId: COHOST }],
};

const aliceRsvp = {
  id: "rsvp-alice",
  eventId: EVENT_ID,
  editToken: "tok-alice",
  userId: ALICE,
  guestName: "Alice",
  status: "GOING",
  responded: true,
  approved: true,
  _count: { answers: 0 },
};

type Viewer = { session: Session | null; token?: string };

const viewers: Record<string, Viewer> = {
  "RSVP edit-token holder": { session: null, token: "tok-alice" },
  "signed-in RSVP guest": {
    session: { userId: ALICE, email: "alice@example.test", role: "GUEST" },
  },
  "ordinary guest": { session: null },
  host: { session: { userId: HOST, email: "host@example.test", role: "HOST" } },
  "co-host": { session: { userId: COHOST, email: "cohost@example.test", role: "HOST" } },
};

async function succeeded(action: () => Promise<{ success?: boolean } | undefined>) {
  try {
    return (await action())?.success === true;
  } catch {
    return false;
  }
}

let writeInCount = 0;
const entryPoints = {
  calendar: {
    write: null,
    run: async (viewer: Viewer) =>
      (
        await calendarGet(
          new Request(
            `http://localhost/e/${SLUG}/calendar.ics${viewer.token ? `?token=${viewer.token}` : ""}`
          ),
          { params: Promise.resolve({ slug: SLUG }) }
        )
      ).status === 200,
  },
  "open-poll vote": {
    write: "voteCreate",
    run: (viewer: Viewer) =>
      succeeded(() => castVote("poll-open", "opt-1", "Visitor", true, viewer.token, "captcha")),
  },
  "RSVP-poll vote": {
    write: "voteCreate",
    run: (viewer: Viewer) =>
      succeeded(() => castVote("poll-rsvp", "opt-1", "Visitor", true, viewer.token, "captcha")),
  },
  "write-in": {
    write: "optionCreate",
    run: (viewer: Viewer) =>
      succeeded(() =>
        addPollOption("poll-open", `Idea ${++writeInCount}`, "Visitor", viewer.token, "captcha")
      ),
  },
  claim: {
    write: "claimCreate",
    run: (viewer: Viewer) =>
      succeeded(() => claimPotluckItem("item-1", "Visitor", 1, viewer.token)),
  },
  comment: {
    write: "commentCreate",
    run: (viewer: Viewer) =>
      succeeded(() =>
        addComment(
          { eventId: EVENT_ID, guestName: "Visitor", body: "Hello!", guestEditToken: viewer.token },
          "captcha"
        )
      ),
  },
} as const;
type EntryPoint = keyof typeof entryPoints;

const ALL = Object.keys(entryPoints) as EntryPoint[];
const NONE: EntryPoint[] = [];
// Without its token a signed-in guest's own RSVP is not proven for RSVP-only
// actions; open polls and comments accept their account.
const SIGNED_IN_ACTIONS: EntryPoint[] = ["calendar", "open-poll vote", "write-in", "comment"];

// What each viewer may do on each kind of event. Anything missing is refused.
const matrix: {
  kind: string;
  event: Row;
  allowed: Record<string, EntryPoint[]>;
}[] = [
  {
    kind: "public (baseline)",
    event: {},
    allowed: {
      "RSVP edit-token holder": ALL,
      "signed-in RSVP guest": SIGNED_IN_ACTIONS,
      // The gate admits them; claims and comments still need an RSVP.
      "ordinary guest": ["calendar", "open-poll vote", "write-in"],
      host: ALL,
      "co-host": ALL,
    },
  },
  {
    kind: "private",
    event: { visibility: "PRIVATE" },
    allowed: {
      "RSVP edit-token holder": ALL,
      "signed-in RSVP guest": SIGNED_IN_ACTIONS,
      "ordinary guest": NONE,
      host: ALL,
      "co-host": ALL,
    },
  },
  {
    kind: "password-protected (not unlocked)",
    event: { passwordHash: "hash" },
    allowed: {
      "RSVP edit-token holder": NONE,
      "signed-in RSVP guest": NONE,
      "ordinary guest": NONE,
      host: ALL,
      "co-host": ALL,
    },
  },
  {
    kind: "cancelled",
    event: { status: "CANCELLED" },
    allowed: {
      "RSVP edit-token holder": NONE,
      "signed-in RSVP guest": NONE,
      "ordinary guest": NONE,
      // Organizers skip the guest rule as before; the page, its calendar file
      // and comments stay closed to everyone.
      host: ["open-poll vote", "RSVP-poll vote", "write-in", "claim"],
      "co-host": ["open-poll vote", "RSVP-poll vote", "write-in", "claim"],
    },
  },
  {
    kind: "private info-only (dormant RSVPs)",
    event: { visibility: "PRIVATE", rsvpEnabled: false },
    allowed: {
      "RSVP edit-token holder": NONE,
      "signed-in RSVP guest": NONE,
      "ordinary guest": NONE,
      // Potluck is off on info-only events.
      host: ["calendar", "open-poll vote", "RSVP-poll vote", "write-in", "comment"],
      "co-host": ["calendar", "open-poll vote", "RSVP-poll vote", "write-in", "comment"],
    },
  },
];

function resetStore(event: Row, viewer: Viewer) {
  h.event = { ...baseEvent, ...event };
  h.rsvps = [{ ...aliceRsvp }];
  h.claims = [];
  h.session = viewer.session;
  Object.values(h.writes).forEach((write) => write.mockClear());
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("#979 one access rule for every guest entry point", () => {
  for (const { kind, event, allowed } of matrix) {
    describe(kind, () => {
      for (const [viewerName, viewer] of Object.entries(viewers)) {
        for (const entry of ALL) {
          const expected = allowed[viewerName].includes(entry);
          it(`${viewerName}: ${entry} is ${expected ? "allowed" : "refused"}`, async () => {
            resetStore(event, viewer);
            const { run, write } = entryPoints[entry];
            expect(await run(viewer)).toBe(expected);
            if (write) {
              expect(h.writes[write]).toHaveBeenCalledTimes(expected ? 1 : 0);
            }
          });
        }
      }
    });
  }
});

describe("#979 owner cleanup survives cancellation, withdrawn access and info-only", () => {
  const cleanupKinds: [string, Row][] = [
    ["cancelled", { status: "CANCELLED" }],
    ["private info-only", { visibility: "PRIVATE", rsvpEnabled: false }],
    ["password-protected (not unlocked)", { passwordHash: "hash" }],
    ["private", { visibility: "PRIVATE" }],
  ];
  const aliceClaim = { id: "claim-1", rsvpId: "rsvp-alice", userId: null, guestName: "Alice" };

  for (const [kind, event] of cleanupKinds) {
    it(`${kind}: the edit-token holder retracts their own vote and releases their own claim`, async () => {
      resetStore(event, viewers["RSVP edit-token holder"]);
      h.claims = [aliceClaim];
      expect(await castVote("poll-rsvp", "opt-1", "Alice", false, "tok-alice")).toEqual({
        success: true,
      });
      expect(h.writes.voteDelete).toHaveBeenCalledWith({
        where: {
          pollId: "poll-rsvp",
          pollOptionId: "opt-1",
          OR: [{ rsvpId: { in: ["rsvp-alice"] } }],
        },
      });
      expect(await unclaimPotluckItem("item-1", "claim-1", "tok-alice")).toMatchObject({
        success: true,
      });
      expect(h.writes.claimDelete).toHaveBeenCalledWith({ where: { id: "claim-1" } });
    });

    it(`${kind}: the signed-in guest removes rows of the RSVP linked to their account`, async () => {
      resetStore(event, viewers["signed-in RSVP guest"]);
      h.claims = [aliceClaim];
      expect(await castVote("poll-open", "opt-1", "Alice", false, undefined, "captcha")).toEqual({
        success: true,
      });
      expect(h.writes.voteDelete).toHaveBeenCalledWith({
        where: {
          pollId: "poll-open",
          pollOptionId: "opt-1",
          OR: [{ rsvpId: { in: ["rsvp-alice"] } }, { userId: ALICE, rsvpId: null }],
        },
      });
      expect(await unclaimPotluckItem("item-1", "claim-1")).toMatchObject({ success: true });
    });
  }

  it("an ordinary guest still removes nothing that is not theirs", async () => {
    resetStore({ status: "CANCELLED" }, viewers["ordinary guest"]);
    h.claims = [aliceClaim];
    expect(await castVote("poll-rsvp", "opt-1", "Alice", false, undefined, "captcha")).toEqual({
      success: true,
    });
    expect(h.writes.voteDelete).not.toHaveBeenCalled();
    expect((await unclaimPotluckItem("item-1", "claim-1")).success).toBe(false);
    expect(h.writes.claimDelete).not.toHaveBeenCalled();
  });

  it("a DELETED event refuses guest cleanup", async () => {
    resetStore({ status: "DELETED" }, viewers["RSVP edit-token holder"]);
    h.claims = [aliceClaim];
    await expect(castVote("poll-rsvp", "opt-1", "Alice", false, "tok-alice")).rejects.toThrow(
      "Forbidden"
    );
    expect(await unclaimPotluckItem("item-1", "claim-1", "tok-alice")).toEqual({
      success: false,
      error: "Forbidden",
    });
    expect(h.writes.voteDelete).not.toHaveBeenCalled();
    expect(h.writes.claimDelete).not.toHaveBeenCalled();
  });
});
