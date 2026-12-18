// The event page judges access on the same read that supplies its content. These tests pin
// that, what a blocked visitor receives, and the fields removed before the event crosses
// into the Client Component (SEC-32/SEC-39).
import "@/tests/helpers/english-request-locale";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  findEvent: vi.fn(),
  findRsvps: vi.fn(),
  user: null as null | { id: string; role: "GUEST" | "HOST" | "ADMIN"; name: string | null },
  cookies: new Map<string, string>(),
}));
vi.mock("@/lib/db", () => ({
  db: {
    event: { findUnique: m.findEvent },
    rSVP: { findMany: m.findRsvps, findFirst: async () => null },
    questionnaireSubmission: { findUnique: async () => null },
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (m.cookies.has(name) ? { value: m.cookies.get(name) } : undefined),
  }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("@/lib/session-user", () => ({
  getSessionUser: async () =>
    m.user && { ...m.user, email: null, avatarUrl: null, preferredLocale: null },
}));
vi.mock("@/lib/effect-catalog", () => ({ resolveEventEffect: async () => null }));
vi.mock("@/lib/config", () => ({ getChannelConfig: async () => ({ email: false, sms: false }) }));
vi.mock("@/lib/apprise/telegram", () => ({ isTelegramOffered: async () => true }));
vi.mock("@/components/event/EventPage", () => ({ EventPage: () => null }));
vi.mock("@/components/event/PasswordGate", () => ({ PasswordGate: () => null }));

import EventRoute, { generateMetadata } from "@/app/e/[slug]/page";
import { latestVoterName } from "@/app/e/[slug]/event-page-data";
import { PasswordGate } from "@/components/event/PasswordGate";
import { POLL_VOTER_COOKIE } from "@/lib/poll-voter-token";
import { hashToken } from "@/lib/hash";

const VOTER = "browser-token-0123456789";
const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 12, minute));
const vote = (voterName: string, minute: number, over = {}) => ({
  id: `vote-${minute}`,
  voterName,
  rsvpId: null,
  userId: null,
  voterTokenHash: null,
  createdAt: at(minute),
  ...over,
});
const comment = (guestName: string, minute: number, over = {}) => ({
  id: `comment-${minute}`,
  eventId: "event-1",
  guestName,
  rsvpId: null,
  voterTokenHash: null,
  body: "hi",
  parentId: null,
  createdAt: at(minute),
  replies: [],
  ...over,
});

const core = {
  id: "event-1",
  slug: "picnic",
  title: "Picnic",
  description: null,
  startAt: new Date("2099-01-01T18:00:00Z"),
  timezone: "UTC",
  hostId: "host-1",
  status: "PUBLISHED",
  visibility: "PUBLIC",
  passwordHash: null as string | null,
  rsvpEnabled: true,
  guestListVis: "ALL",
  guestInvitedList: "EXPANDED",
  guestInvitedCount: "EXACT",
  theme: null,
};
const content = {
  host: { id: "host-1", name: "Hank", email: "hank@example.test", avatarUrl: null },
  coHosts: [
    {
      id: "c1",
      userId: "cohost-1",
      displayName: null,
      user: { name: "Cora", email: "cora@example.test" },
    },
  ],
  infoSections: [],
  rsvpFields: [],
  updates: [],
  rsvps: [{ id: "rsvp-1", guestName: "Greta Guest", status: "GOING" }],
  activityEvents: [],
  potluckItems: [
    {
      id: "item-1",
      label: "Chips",
      claims: [{ id: "claim-1", guestName: "Hank", rsvpId: null, userId: "host-1" }],
    },
  ],
  comments: [
    comment("Earlier Me", 5, { voterTokenHash: hashToken(VOTER) }),
    comment("Other", 9, {
      replies: [comment("Latest Me", 8, { voterTokenHash: hashToken(VOTER) })],
    }),
  ],
  polls: [
    {
      id: "poll-1",
      hideVoters: true,
      options: [
        {
          id: "option-1",
          creatorName: "Writer",
          votes: [
            vote("Hidden Voter", 1),
            vote("My Vote", 2, { voterTokenHash: hashToken(VOTER) }),
            vote("Host Vote", 3, { userId: "host-1" }),
          ],
        },
      ],
    },
  ],
};

type PageProps = {
  event: Record<string, unknown> & typeof content & { invitedCount: number };
  initialVoterName: string;
  telegramEnabled: boolean;
  hasPassword: boolean;
};
const open = async (overrides: Partial<typeof core> = {}) => {
  m.findEvent.mockResolvedValue({ ...core, ...content, ...overrides });
  return (await EventRoute({
    params: Promise.resolve({ slug: "picnic" }),
    searchParams: Promise.resolve({}),
  })) as ReactElement<PageProps>;
};

beforeEach(() => {
  vi.clearAllMocks();
  m.user = null;
  m.cookies.clear();
  m.findRsvps.mockResolvedValue([]);
});

describe("event page reads", () => {
  it("judges access on the read that supplies the content", async () => {
    await open();
    expect(m.findEvent).toHaveBeenCalledTimes(1);
    const { include } = m.findEvent.mock.calls[0][0];
    expect(Object.keys(include)).toEqual(
      expect.arrayContaining(["coHosts", "rsvps", "comments", "polls", "potluckItems"])
    );
  });

  it("puts only the event's public title into its metadata", async () => {
    m.findEvent.mockResolvedValue({ ...core, ...content });
    const metadata = await generateMetadata({
      params: Promise.resolve({ slug: "picnic" }),
      searchParams: Promise.resolve({}),
    });
    expect(metadata.title).toBe("Picnic");
    expect(JSON.stringify(metadata)).not.toMatch(/example\.test|Greta|Hidden Voter/);
  });

  it.each<[string, Partial<typeof core>]>([
    ["a deleted event", { status: "DELETED" }],
    ["a private event", { visibility: "PRIVATE" }],
    ["a private event with a password", { visibility: "PRIVATE", passwordHash: "hash" }],
    ["a password-protected event", { passwordHash: "hash" }],
  ])("sends no content to a visitor blocked from %s", async (_name, overrides) => {
    const element = await open(overrides);
    if (overrides.passwordHash) expect(element.type).toBe(PasswordGate);
    expect(renderToStaticMarkup(element)).not.toMatch(/Picnic|Greta|Hidden Voter|example\.test/);
    expect(m.findRsvps).not.toHaveBeenCalled();
  });

  it("treats a cancelled event as missing", async () => {
    await expect(open({ status: "CANCELLED" })).rejects.toThrow("NOT_FOUND");
  });

  it("leaves dormant RSVPs and the potluck out of an info-only event", async () => {
    const { props } = await open({ rsvpEnabled: false });
    expect(props.event.rsvps).toEqual([]);
    expect(props.event.potluckItems).toEqual([]);
    expect(props.event.comments).toHaveLength(2);
    expect(m.findRsvps).not.toHaveBeenCalled();
  });
});

describe("event page payload", () => {
  it("strips server-internal and host-only fields for an anonymous visitor", async () => {
    m.cookies.set(POLL_VOTER_COOKIE, VOTER);
    m.findRsvps.mockResolvedValue([{ id: "i1", guestName: "Ivy Invited", editToken: "secret" }]);
    const { props } = await open();
    expect(props.event).toMatchObject({ title: "Picnic", pendingRsvps: [], invitedCount: 1 });
    expect(JSON.stringify(props.event)).not.toMatch(
      /passwordHash|voterTokenHash|editToken|example\.test|Hidden Voter|Host Vote|Writer/
    );
    expect(
      props.event.polls[0].options[0].votes.map((row) => [
        row.voterName,
        (row as { isMine?: boolean }).isMine,
      ])
    ).toEqual([
      ["", false],
      ["My Vote", true],
      ["", false],
    ]);
    expect(props).toMatchObject({
      initialVoterName: "Latest Me",
      telegramEnabled: false,
      hasPassword: false,
    });
    // Pending RSVPs carry guest emails, so a visitor's request never reads them.
    expect(m.findRsvps).toHaveBeenCalledTimes(1);
    expect(m.findRsvps.mock.calls[0][0].where).toEqual({ eventId: "event-1", status: "INVITED" });
  });

  it("keeps the host's view, without the password hash or raw identities", async () => {
    m.user = { id: "host-1", role: "HOST", name: "Hank" };
    m.findRsvps.mockImplementation(async ({ where }: { where: { approved?: boolean } }) =>
      where.approved === false
        ? [{ id: "p1", guestName: "Pat", contacts: [{ destination: "pat@example.test" }] }]
        : []
    );
    const { props } = await open({ passwordHash: "hash" });
    expect(props.event).not.toHaveProperty("passwordHash");
    expect(props.event.host.email).toBe("hank@example.test");
    expect(props.event.pendingRsvps).toEqual([
      { id: "p1", guestName: "Pat", guestEmail: "pat@example.test" },
    ]);
    expect(props.event.potluckItems[0].claims).toEqual([
      { id: "claim-1", guestName: "Hank", isMine: true },
    ]);
    const votes = JSON.stringify(props.event.polls[0].options[0].votes);
    expect(votes).toContain('"voterName":"Hidden Voter"');
    expect(votes).not.toMatch(/voterTokenHash|userId|rsvpId/);
    expect(props).toMatchObject({
      hasPassword: true,
      telegramEnabled: true,
      initialVoterName: "",
    });
  });
});

describe("latestVoterName", () => {
  type Content = Parameters<typeof latestVoterName>[2];
  const content = (votes: object[], comments: object[]) =>
    ({ polls: [{ options: [{ votes }] }], comments }) as unknown as Content;
  const mine = { voterTokenHash: "mine" };

  it("uses the browser's latest name, and the later source on a tie", () => {
    const submission = { respondentName: "Form", updatedAt: at(5) };
    expect(latestVoterName(null, null, content([], []))).toBe("");
    expect(latestVoterName(null, submission, content([vote("V", 9, mine)], []))).toBe("Form");
    expect(latestVoterName("mine", submission, content([vote("V", 4, mine)], []))).toBe("Form");
    expect(latestVoterName("mine", submission, content([vote("V", 5, mine)], []))).toBe("V");
    expect(
      latestVoterName("mine", null, content([vote("V", 5, mine)], [comment("C", 5, mine)]))
    ).toBe("C");
    expect(
      latestVoterName("mine", null, content([vote("Other", 9)], [comment("C", 1, mine)]))
    ).toBe("C");
  });
});
