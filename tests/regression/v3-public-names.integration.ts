// Root cause (v3.0.0 final QC, blocker 2): `session.email` was used as a host's name. It holds
// the full address, or the phone number of an account without one, and it went into the public
// activity feed. Comments fell back to the full address too, and dashboard cards shipped the
// addresses of hosts and co-hosts to their guests. One helper (`lib/public-name.ts`) now gives
// the name, and entries that older releases stored are masked when guests read them.
import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "@/tests/integration/helpers/db";

const m = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("@/lib/session", () => ({ getSession: m.session }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: vi.fn() }),
  headers: async () => new Headers(),
}));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendEventInviteEmail: vi.fn(async () => undefined),
}));

import { addComment } from "@/app/actions/event/comments";
import {
  getDashboardActivity,
  getDashboardEvents,
  getDashboardInvites,
} from "@/app/actions/event/dashboard";
import { sendGuestInvitations } from "@/app/actions/event/invites";
import { deleteRsvpAsHost, updateRsvpAsHost } from "@/app/actions/event/rsvp";
import { buildEventPayload, getEventPageData } from "@/app/e/[slug]/event-page-data";

const EMAIL = "host.person@example.test";
const PHONE = "+15550104444";
const accounts: [string, { name?: string; email?: string; phone?: string }, string][] = [
  ["a named account", { name: "Hank", email: EMAIL }, "Hank"],
  ["an account without a name", { email: EMAIL }, "host.person"],
  ["an account with only a phone number", { phone: PHONE }, "Host"],
];
const contacts = /host\.person@|cohost@|5550104444/;
let eventId = "";
let rsvpId = "";
let guest: { id: string; email: string | null };

async function signIn(user: { id: string; email: string | null; phone?: string | null } | null) {
  // As lib/session.ts does it: the "email" of an account without one is its phone number.
  m.session.mockResolvedValue(
    user && { userId: user.id, email: user.email ?? user.phone, role: "GUEST" }
  );
}
async function setUp(host: (typeof accounts)[number][1]) {
  await truncateAll();
  vi.stubEnv("TURNSTILE_SITE_KEY", "");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "");
  vi.stubEnv("EMAIL_PROVIDER", "smtp");
  vi.stubEnv("SMTP_HOST", "smtp.example.test");
  vi.stubEnv("EMAIL_FROM", "rsvp@example.test");
  const owner = await db.user.create({ data: { ...host, role: "HOST" } });
  guest = await db.user.create({ data: { name: "Ada", email: "ada@example.test" } });
  const cohost = await db.user.create({ data: { email: "cohost@example.test" } });
  const event = await db.event.create({
    data: {
      title: "Party",
      slug: "public-names",
      hostId: owner.id,
      startAt: new Date("2099-01-01T12:00:00Z"),
      status: "PUBLISHED",
      visibility: "PUBLIC",
      commentsEnabled: true,
      coHosts: { create: { userId: cohost.id } },
      rsvps: {
        create: { guestName: "Ada", userId: guest.id, status: "GOING", approved: true },
      },
    },
    include: { rsvps: true },
  });
  eventId = event.id;
  rsvpId = event.rsvps[0].id;
  return owner;
}
const visitor = {
  isHost: false,
  isLoggedInGuest: false,
  hasValidToken: false,
  userId: undefined,
  guestRsvpId: undefined,
  voterTokenHash: null,
};
async function pageFor(viewer: Partial<typeof visitor> = {}) {
  const event = await getEventPageData("public-names");
  return buildEventPayload(
    event!,
    { pendingRsvps: [], invitedGuests: [], invitedCount: 0 },
    { ...visitor, ...viewer }
  ).eventForClient;
}

describe.each(accounts)("%s", (_label, account, shownName) => {
  let owner: Awaited<ReturnType<typeof setUp>>;
  beforeEach(async () => {
    owner = await setUp(account);
  });

  it("appears by name when hosting, never by address or number", async () => {
    await signIn(owner);
    expect(
      await updateRsvpAsHost(rsvpId, { guestName: "Ada", status: "MAYBE", plusOneCount: 0 })
    ).toMatchObject({ success: true });
    expect(
      await sendGuestInvitations(eventId, [
        {
          contact: "grace@example.test",
          name: "Grace",
          expectedDisposition: "new",
          expectedGuestName: "Grace",
        },
      ])
    ).toMatchObject({ success: true });
    const body = "Write to me at someone@example.test";
    expect(
      await addComment({ eventId, guestName: "ignored", body, guestEditToken: null })
    ).toMatchObject({ success: true });

    await vi.waitFor(async () => expect(await db.activityEvent.count()).toBe(3));
    const rows = await db.activityEvent.findMany();
    expect(rows.map((row) => row.actorName)).toEqual([shownName, shownName, shownName]);
    expect(JSON.stringify(rows)).not.toMatch(contacts);
    // Only names are public names. What people write stays as they wrote it.
    expect(await db.comment.findFirstOrThrow()).toMatchObject({ guestName: shownName, body });

    const page = await pageFor();
    expect(JSON.stringify(page)).not.toMatch(contacts);
    expect(page.host).toMatchObject({ name: shownName === "Host" ? null : shownName });
    expect(page.coHosts[0].user).toEqual({ name: "cohost", email: null });
  });

  it("sends no address or number to a guest's dashboard", async () => {
    await signIn(guest);
    const cards = await getDashboardInvites();
    expect(cards).toHaveLength(1);
    expect(JSON.stringify(cards)).not.toMatch(contacts);
    expect(cards[0].coHosts).toEqual([{ id: expect.any(String), name: "cohost", avatarUrl: null }]);
    await signIn(owner);
    expect(JSON.stringify(await getDashboardEvents())).not.toMatch(contacts);
  });
});

it("names a signed-in commenter without an RSVP", async () => {
  await setUp(accounts[0][1]);
  for (const [data, name] of [
    [{ email: "vera@example.test" }, "vera"],
    [{ phone: PHONE }, "Guest"],
  ] as const) {
    await signIn(await db.user.create({ data }));
    expect(await addComment({ eventId, guestName: "ignored", body: "Hi" })).toMatchObject({
      success: true,
    });
    expect(await db.comment.findFirstOrThrow({ orderBy: { createdAt: "desc" } })).toMatchObject({
      guestName: name,
    });
  }
});

it("does not repeat a guest's number in new activity lines", async () => {
  await signIn(await setUp(accounts[0][1]));
  // v1.x saved the number as the name of a guest who was invited by text.
  await db.rSVP.update({ where: { id: rsvpId }, data: { guestName: PHONE } });
  await updateRsvpAsHost(rsvpId, { guestName: PHONE, status: "MAYBE", plusOneCount: 0 });
  await vi.waitFor(async () => expect(await db.activityEvent.count()).toBe(1));
  await deleteRsvpAsHost(rsvpId);
  await vi.waitFor(async () => expect(await db.activityEvent.count()).toBe(2));
  const rows = await db.activityEvent.findMany();
  expect(rows.map((row) => row.detail).sort()).toEqual([
    "Guest's RSVP was removed",
    "updated Guest to maybe",
  ]);
});

it("masks entries that older releases stored, for guests only", async () => {
  const owner = await setUp(accounts[1][1]);
  await db.activityEvent.createMany({
    data: [
      { eventId, type: "rsvp_update", actorName: EMAIL, detail: "updated Ada to going" },
      {
        eventId,
        type: "guest_invite",
        actorName: PHONE,
        detail: `${PHONE} invited 2 guests`,
      },
      {
        eventId,
        type: "comment_new",
        actorName: EMAIL,
        detail: `${EMAIL} commented: "mail me: ${EMAIL}"`,
      },
    ],
  });
  await db.comment.create({ data: { eventId, guestName: EMAIL, body: `Mine is ${EMAIL}` } });

  await signIn(guest);
  const feed = await getDashboardActivity([eventId]);
  expect(feed.map(({ actorName, detail }) => [actorName, detail]).sort()).toEqual([
    ["Guest", "Guest invited 2 guests"],
    // The quoted comment is the writer's own words.
    ["host.person", `host.person commented: "mail me: ${EMAIL}"`],
    ["host.person", "updated Ada to going"],
  ]);
  const page = await pageFor();
  expect(page.comments[0]).toMatchObject({ guestName: "host.person", body: `Mine is ${EMAIL}` });
  // The page never loads activity copies of comments, so two of the three rows are left.
  expect(page.activityEvents).toHaveLength(2);
  expect(JSON.stringify(page.activityEvents)).not.toMatch(contacts);

  await signIn(owner);
  const own = await getDashboardActivity([eventId]);
  expect(own.map((row) => row.actorName).sort()).toEqual([PHONE, EMAIL, EMAIL]);
  const hostPage = await pageFor({ isHost: true });
  expect(hostPage.host.email).toBe(EMAIL);
  expect(hostPage.comments[0].guestName).toBe(EMAIL);
});
