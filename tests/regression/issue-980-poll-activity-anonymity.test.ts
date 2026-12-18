// Issue #980 — anonymous poll actors leaked through the activity feeds.
//
// Root cause: poll activity rows carried a plain actor name and nothing tying
// them to their poll, so both feeds (the event page payload and the dashboard)
// could only filter them by guest-list visibility.
//   1. Vote rows logged while a poll showed voters stayed visible to guests
//      after the host switched the poll to hidden voters.
//   2. Write-ins on an anonymous poll were logged under the author's name.
//   3. A retraction was logged under the name the client submitted, even when
//      nothing was removed, so anyone could post "<name> retracted a vote".
//
// Fix: `ActivityEvent.pollId` (nullable, ON DELETE SET NULL, no backfill),
// written by castVote and addPollOption; a retraction is logged only when a
// vote was removed, under the removed vote's stored name; anonymous write-ins
// store no actor. Both feeds read the poll's current `hideVoters` through one
// projection (`lib/guestList.ts#projectActivityForViewer`): guests lose vote
// rows of hidden or unattributable polls and write-in authors on them; hosts
// keep every row.
//
// The suite drives the real actions into an in-memory store and checks the
// serialized output of the real event page route and dashboard action.

import "@/tests/helpers/english-request-locale";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

type Row = Record<string, unknown>;

const s = vi.hoisted(() => ({
  polls: {} as Record<string, Record<string, unknown>>,
  options: [] as Record<string, unknown>[],
  votes: [] as Record<string, unknown>[],
  activities: [] as Record<string, unknown>[],
  rsvps: [] as Record<string, unknown>[],
  session: null as null | { userId: string; email: string; role: "GUEST" | "HOST" | "ADMIN" },
  cookies: new Map<string, string>(),
  seq: 0,
}));

function matchValue(actual: unknown, expected: unknown): boolean {
  if (expected && typeof expected === "object") {
    if ("in" in expected) return (expected as { in: unknown[] }).in.includes(actual);
    if ("equals" in expected) return actual === (expected as { equals: unknown }).equals;
  }
  return actual === expected;
}

function matchWhere(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) =>
    key === "OR"
      ? (value as Row[]).some((branch) => matchWhere(row, branch))
      : matchValue(row[key], value)
  );
}

vi.mock("@/lib/db", () => {
  const EVENT = {
    id: "event-980",
    slug: "poll-night",
    title: "Poll Night",
    hostId: "host-user",
    status: "PUBLISHED",
    visibility: "PUBLIC",
    passwordHash: null,
    rsvpEnabled: true,
    guestListVis: "ALL",
    commentsEnabled: true,
    coHosts: [] as { userId: string }[],
  };
  const nextId = (prefix: string) => `${prefix}-${++s.seq}`;
  const joinedActivities = () =>
    [...s.activities]
      .sort((a, b) => (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime())
      .map((activity): Row => {
        const poll = activity.pollId ? s.polls[activity.pollId as string] : undefined;
        return { ...activity, poll: poll ? { hideVoters: poll.hideVoters } : null };
      });
  const client = {
    $executeRaw: vi.fn(),
    event: {
      findUnique: async () => ({
        ...EVENT,
        description: null,
        startAt: new Date("2099-01-01T18:00:00Z"),
        endAt: null,
        host: { id: EVENT.hostId, name: "Hank Host", email: "host@example.test", avatarUrl: null },
        theme: null,
        infoSections: [],
        rsvpFields: [],
        rsvps: s.rsvps.map((rsvp) => ({
          id: rsvp.id,
          guestName: rsvp.guestName,
          status: rsvp.status,
          plusOneCount: 0,
          note: null,
          createdAt: new Date("2026-12-01T00:00:00Z"),
          user: null,
        })),
        updates: [],
        potluckItems: [],
        comments: [],
        activityEvents: joinedActivities().filter((activity) => activity.type !== "comment_new"),
        polls: Object.values(s.polls).map((poll) => ({
          ...poll,
          options: s.options
            .filter((option) => option.pollId === poll.id)
            .map((option) => ({
              ...option,
              votes: s.votes
                .filter((vote) => vote.pollOptionId === option.id)
                .map(({ id, voterName, rsvpId, userId, voterTokenHash, createdAt }) => ({
                  id,
                  voterName,
                  rsvpId,
                  userId,
                  voterTokenHash,
                  createdAt,
                })),
            })),
        })),
      }),
      findMany: async () => [
        { id: EVENT.id, hostId: EVENT.hostId, guestListVis: "ALL", coHosts: [] },
      ],
    },
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        name: where.id === EVENT.hostId ? "Hank Host" : null,
        email: `${where.id}@example.test`,
      }),
    },
    rSVP: {
      findFirst: async ({ where }: { where: Row }) =>
        s.rsvps.find((rsvp) => matchWhere(rsvp, where)) ?? null,
      findMany: async ({ where }: { where: Row }) =>
        s.rsvps.filter((rsvp) => matchWhere(rsvp, where)),
    },
    questionnaireSubmission: { findUnique: async () => null },
    poll: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const poll = s.polls[where.id];
        return poll ? { ...poll, event: EVENT } : null;
      },
    },
    pollOption: {
      findUnique: async ({ where }: { where: Row }) =>
        s.options.find((option) => matchWhere(option, where)) ?? null,
      findFirst: async ({ where }: { where: Row }) =>
        s.options.find((option) => matchWhere(option, where)) ?? null,
      create: async ({ data }: { data: Row }) => {
        const option = { id: nextId("option"), createdAt: new Date(), ...data };
        s.options.push(option);
        return option;
      },
    },
    pollVote: {
      findMany: async ({ where }: { where: Row }) => s.votes.filter((v) => matchWhere(v, where)),
      deleteMany: async ({ where }: { where: Row }) => {
        const before = s.votes.length;
        s.votes = s.votes.filter((vote) => !matchWhere(vote, where));
        return { count: before - s.votes.length };
      },
      create: async ({ data }: { data: Row }) => {
        const vote = { id: nextId("vote"), createdAt: new Date(), ...data };
        s.votes.push(vote);
        return vote;
      },
    },
    activityEvent: {
      create: async ({ data }: { data: Row }) => {
        const id = nextId("activity");
        const row = {
          id,
          pollId: null,
          createdAt: new Date(Date.UTC(2026, 11, 1, 12, 0, s.seq)),
          ...data,
        };
        s.activities.push(row);
        return row;
      },
      findMany: async () =>
        joinedActivities().map((activity) => ({
          ...activity,
          event: { title: EVENT.title, slug: EVENT.slug },
        })),
    },
    systemConfig: { findMany: async () => [] },
  };
  return { db: { ...client, $transaction: async (cb: (tx: unknown) => unknown) => cb(client) } };
});
vi.mock("@/lib/session", () => ({ getSession: async () => s.session }));
vi.mock("@/lib/session-user", () => ({
  getSessionUser: async () =>
    s.session
      ? {
          id: s.session.userId,
          email: s.session.email,
          name: null,
          avatarUrl: null,
          preferredLocale: null,
          role: s.session.role,
        }
      : null,
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (s.cookies.has(name) ? { value: s.cookies.get(name) } : undefined),
    set: (name: string, value: string) => s.cookies.set(name, value),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: vi.fn() }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: async () => ({ success: true }) }));
vi.mock("@/lib/clientIp", () => ({
  isTrustedIpConfigured: () => false,
  getClientIp: async () => "127.0.0.1",
}));
vi.mock("@/lib/effect-catalog", () => ({ resolveEventEffect: async () => null }));
vi.mock("@/lib/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/config")>()),
  getChannelConfig: async () => ({ email: false, sms: false }),
}));
vi.mock("@/components/event/EventPage", () => ({ EventPage: () => null }));
vi.mock("@/components/event/PasswordGate", () => ({ PasswordGate: () => null }));
vi.mock("@/components/ui/AppShell", () => ({ AppShell: () => null }));

import EventRoute from "@/app/e/[slug]/page";
import { getDashboardActivity } from "@/app/actions/event/dashboard";
import { addPollOption, castVote } from "@/app/actions/event/polls";

const EVENT_ID = "event-980";
const HOST_SESSION = { userId: "host-user", email: "host@example.test", role: "HOST" as const };
const ALICE_ACCOUNT = { userId: "alice-user", email: "alice@example.test", role: "GUEST" as const };

type FeedRow = { id: string; type: string; actorName: string | null; detail: string };
type PagePoll = {
  id: string;
  options: { text: string; votes: { voterName: string; isMine: boolean }[] }[];
};

function rsvp(name: string, userId: string | null) {
  return {
    id: `rsvp-${name.toLowerCase()}`,
    eventId: EVENT_ID,
    editToken: `tok-${name.toLowerCase()}`,
    userId,
    guestName: name,
    status: "GOING",
    responded: true,
    approved: true,
    _count: { answers: 0 },
  };
}

function addPoll(id: string, hideVoters: boolean, requireRsvp = true) {
  s.polls[id] = {
    id,
    eventId: EVENT_ID,
    question: `${id}?`,
    multiChoice: true,
    allowGuestsToAdd: true,
    requireRsvp,
    locked: false,
    hideVoters,
    createdAt: new Date(),
  };
  for (const text of ["Yes", "No"]) {
    s.options.push({ id: `${id}-${text}`, pollId: id, text, creatorName: null });
  }
}

const asGuest = (name: string) => ({ session: null, token: `tok-${name.toLowerCase()}` });
const asHost = { session: HOST_SESSION, token: undefined };

async function pageFor(viewer: { session: typeof s.session; token?: string }) {
  s.session = viewer.session;
  const element = (await EventRoute({
    params: Promise.resolve({ slug: "poll-night" }),
    searchParams: Promise.resolve(viewer.token ? { token: viewer.token } : {}),
  } as Parameters<typeof EventRoute>[0])) as ReactElement<{
    event: { activityEvents: FeedRow[]; polls: PagePoll[] };
  }>;
  const event = element.props.event;
  return { feed: event.activityEvents, polls: event.polls, serialized: JSON.stringify(event) };
}

async function dashboardFor(session: typeof s.session) {
  s.session = session;
  const rows = (await getDashboardActivity([EVENT_ID])) as unknown as FeedRow[];
  return { feed: rows, serialized: JSON.stringify(rows) };
}

const summary = (feed: FeedRow[]) =>
  feed
    .filter((row) => row.type.startsWith("poll_"))
    .map((row) => `${row.type}:${row.actorName ?? "-"}`)
    .sort();

async function vote(name: string, pollId: string, option: string, isVoted = true) {
  return castVote(
    pollId,
    `${pollId}-${option}`,
    "Spoofed Name",
    isVoted,
    `tok-${name.toLowerCase()}`
  );
}

beforeEach(() => {
  s.polls = {};
  s.options = [];
  s.votes = [];
  s.activities = [];
  s.rsvps = [rsvp("Alice", ALICE_ACCOUNT.userId), rsvp("Bob", null)];
  s.session = null;
  s.cookies.clear();
  s.seq = 0;
});

describe("#980 poll activity follows the poll's current anonymity", () => {
  it("adds an additive, rollback-safe migration whose poll link clears on poll deletion", () => {
    const dir = path.join(process.cwd(), "prisma/postgres-migrations");
    const name = readdirSync(dir).find((entry) => entry.endsWith("_activity_event_poll_id"));
    const sql = readFileSync(path.join(dir, name!, "migration.sql"), "utf8")
      .split("\n")
      .filter((line) => !line.startsWith("--") && line.trim())
      .join("\n");
    expect(sql).toContain('ADD COLUMN     "pollId" TEXT;');
    expect(sql).toContain('CREATE INDEX "ActivityEvent_pollId_idx"');
    expect(sql).toContain("ON DELETE SET NULL");
    expect(sql).not.toMatch(/NOT NULL|DROP|UPDATE "ActivityEvent"/);
  });

  it("mixed visible and anonymous polls: guests see visible voters only, hosts see all", async () => {
    addPoll("visible", false);
    addPoll("anonymous", true);
    await vote("Alice", "visible", "Yes");
    await vote("Bob", "visible", "No");
    await vote("Alice", "anonymous", "Yes");
    await vote("Bob", "anonymous", "No");
    s.session = null;
    await addPollOption("anonymous", "Maybe", "Spoofed", "tok-bob", "captcha");
    await addPollOption("visible", "Later", "Spoofed", "tok-bob", "captcha");

    // Anonymous votes never produce activity; the anonymous write-in has no actor.
    expect(s.activities.filter((row) => row.pollId === "anonymous")).toEqual([
      expect.objectContaining({ type: "poll_option_add", actorName: null }),
    ]);

    const expectedGuest = [
      "poll_option_add:-",
      "poll_option_add:Bob",
      "poll_vote:Alice",
      "poll_vote:Bob",
    ];
    const guestPage = await pageFor(asGuest("Alice"));
    expect(summary(guestPage.feed)).toEqual(expectedGuest);
    // Poll options carry their own pollId; the feed rows must not.
    expect(JSON.stringify(guestPage.feed)).not.toMatch(/pollId|hideVoters|"poll"/);

    const guestDashboard = await dashboardFor(ALICE_ACCOUNT);
    expect(summary(guestDashboard.feed)).toEqual(expectedGuest);
    expect(guestDashboard.serialized).not.toMatch(/pollId|hideVoters|"poll"/);

    const hostPage = await pageFor(asHost);
    expect(summary(hostPage.feed)).toEqual(expectedGuest);
    expect(JSON.stringify(hostPage.feed)).not.toMatch(/pollId|hideVoters|"poll"/);
    // The host view still names the anonymous write-in's author on the option.
    const anonymous = hostPage.polls.find((poll) => poll.id === "anonymous")!;
    expect(JSON.stringify(anonymous)).toContain('"creatorName":"Bob"');
  });

  it("switching a poll to hidden hides its earlier votes from guests, and back again", async () => {
    addPoll("lunch", false);
    await vote("Alice", "lunch", "Yes");
    await vote("Bob", "lunch", "No");
    await addPollOption("lunch", "Tacos", "Spoofed", "tok-bob", "captcha");

    s.polls.lunch.hideVoters = true;
    for (const { feed, serialized } of [
      await pageFor(asGuest("Alice")),
      await dashboardFor(ALICE_ACCOUNT),
    ]) {
      expect(summary(feed)).toEqual(["poll_option_add:-"]);
      expect(serialized).not.toMatch(/"actorName":"(Alice|Bob)"/);
    }
    for (const { feed } of [await pageFor(asHost), await dashboardFor(HOST_SESSION)]) {
      expect(summary(feed)).toEqual(["poll_option_add:Bob", "poll_vote:Alice", "poll_vote:Bob"]);
    }

    // Guests keep their own vote state, every option and the totals.
    const { polls } = await pageFor(asGuest("Alice"));
    const lunch = polls.find((poll) => poll.id === "lunch")!;
    expect(lunch.options.map((option) => option.text)).toEqual(["Yes", "No", "Tacos"]);
    expect(lunch.options.map((option) => option.votes.length)).toEqual([1, 1, 0]);
    expect(lunch.options[0].votes[0]).toMatchObject({ voterName: "Alice", isMine: true });
    expect(lunch.options[1].votes[0]).toMatchObject({ voterName: "", isMine: false });

    s.polls.lunch.hideVoters = false;
    for (const { feed } of [await pageFor(asGuest("Alice")), await dashboardFor(ALICE_ACCOUNT)]) {
      expect(summary(feed)).toEqual(["poll_option_add:Bob", "poll_vote:Alice", "poll_vote:Bob"]);
    }
  });

  it("legacy rows without a poll link are treated as unattributable", async () => {
    for (const type of ["poll_vote", "poll_vote_retracted", "poll_option_add", "poll_create"]) {
      s.activities.push({
        id: `legacy-${type}`,
        eventId: EVENT_ID,
        type,
        actorName: "Legacy Larry",
        detail: `${type} detail`,
        createdAt: new Date("2026-11-01T12:00:00Z"),
        pollId: null,
      });
    }
    for (const { feed, serialized } of [
      await pageFor(asGuest("Alice")),
      await dashboardFor(ALICE_ACCOUNT),
    ]) {
      expect(summary(feed)).toEqual(["poll_create:Legacy Larry", "poll_option_add:-"]);
      expect(serialized.match(/Legacy Larry/g)).toHaveLength(1);
    }
    for (const { feed } of [await pageFor(asHost), await dashboardFor(HOST_SESSION)]) {
      expect(summary(feed)).toEqual([
        "poll_create:Legacy Larry",
        "poll_option_add:Legacy Larry",
        "poll_vote:Legacy Larry",
        "poll_vote_retracted:Legacy Larry",
      ]);
    }
  });

  it("a deleted poll's activity (poll link set to null) is unattributable", async () => {
    addPoll("gone", false);
    await vote("Alice", "gone", "Yes");
    await addPollOption("gone", "Other", "Spoofed", "tok-bob", "captcha");
    delete s.polls.gone;
    for (const row of s.activities) if (row.pollId === "gone") row.pollId = null; // ON DELETE SET NULL

    for (const { feed } of [await pageFor(asGuest("Alice")), await dashboardFor(ALICE_ACCOUNT)]) {
      expect(summary(feed)).toEqual(["poll_option_add:-"]);
    }
    expect(summary((await dashboardFor(HOST_SESSION)).feed)).toEqual([
      "poll_option_add:Bob",
      "poll_vote:Alice",
    ]);
  });

  it("a retraction that removes nothing logs no activity", async () => {
    addPoll("snacks", false);
    await vote("Alice", "snacks", "Yes");
    const before = s.activities.length;
    await vote("Alice", "snacks", "No", false);
    await vote("Bob", "snacks", "Yes", false);
    expect(s.activities).toHaveLength(before);
    expect(s.votes).toHaveLength(1);
  });

  it("an anonymous retraction is logged under the stored name, never the submitted one", async () => {
    addPoll("open", false, false);
    s.session = null;
    await castVote("open", "open-Yes", "Sam", true, undefined, "captcha");
    await castVote("open", "open-Yes", "Mallory", false, undefined, "captcha");
    // A second browser with no vote submits a name and removes nothing.
    s.cookies.clear();
    await castVote("open", "open-No", "Mallory", false, undefined, "captcha");

    expect(s.activities.map((row) => [row.type, row.actorName, row.pollId])).toEqual([
      ["poll_vote", "Sam", "open"],
      ["poll_vote_retracted", "Sam", "open"],
    ]);
    for (const { serialized } of [
      await pageFor(asGuest("Alice")),
      await dashboardFor(ALICE_ACCOUNT),
      await pageFor(asHost),
    ]) {
      expect(serialized).not.toContain("Mallory");
    }
  });
});
