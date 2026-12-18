// Task d2b41b29: an event page could send content the viewer was never allowed to see.
//
// Root cause: the event, guest-list, RSVP and settings pages checked access on one read of
// the event (shared with generateMetadata through React's cache) and loaded the content
// with a second read by event ID. When the host made the event private, hid the guest list
// or removed a co-host in between, the old permission released the new content.
//
// Fix: each page authorizes the viewer from the same read that supplies its content.
//
// Each case builds the metadata, commits the restriction together with a new secret, then
// inspects everything the page would serialize. The commit lands either while the page looks
// up the session (a stale metadata read) or right after its first event read (a second read).
import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "../integration/helpers/db";

const m = vi.hoisted(() => ({
  memos: [] as Map<string, unknown>[],
  viewer: null as null | { id: string; email: string; role: "GUEST" | "HOST" },
  duringSessionLookup: null as null | (() => Promise<unknown>),
  afterEventRead: null as null | (() => Promise<unknown>),
}));

// Vitest loads React's client build, where cache() never shares. Share results within one
// request, as the server runtime does, so a page can see what generateMetadata read.
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  cache: (read: (...args: unknown[]) => unknown) => {
    const memo = new Map<string, unknown>();
    m.memos.push(memo);
    return (...args: unknown[]) => {
      const key = JSON.stringify(args);
      if (!memo.has(key)) memo.set(key, read(...args));
      return memo.get(key);
    };
  },
}));
vi.mock("@/lib/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...original,
    db: original.db.$extends({
      query: {
        event: {
          async findUnique({ args, query }) {
            const event = await query(args);
            const change = m.afterEventRead;
            m.afterEventRead = null;
            await change?.();
            return event;
          },
        },
      },
    }),
  };
});
vi.mock("@/lib/session-user", () => ({
  getSessionUser: async () => {
    const change = m.duringSessionLookup;
    m.duringSessionLookup = null;
    await change?.();
    return m.viewer && { ...m.viewer, name: null, avatarUrl: null, preferredLocale: null };
  },
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("@/app/actions/event", () => ({ getActiveThemePresets: async () => [] }));
vi.mock("@/lib/editor-icon-summaries", () => ({ getEditorIconSummaries: async () => [] }));
vi.mock("@/lib/config", () => ({ getChannelConfig: async () => ({ email: false, sms: false }) }));
vi.mock("@/lib/apprise/telegram", () => ({ isTelegramOffered: async () => false }));
vi.mock("@/components/event/EventPage", () => ({ EventPage: () => null }));
vi.mock("@/components/event/PasswordGate", () => ({ PasswordGate: () => null }));
vi.mock("@/components/event/SettingsPage", () => ({ SettingsPage: () => null }));
vi.mock("@/components/event/GuestListFilter", () => ({ GuestListFilter: () => null }));
vi.mock("@/components/event/EventAtmosphere", () => ({ EventAtmosphere: () => null }));
vi.mock("@/components/rsvp/RsvpFlow", () => ({ RsvpFlow: () => null }));

import * as eventRoute from "@/app/e/[slug]/page";
import * as guestsRoute from "@/app/e/[slug]/guests/page";
import * as rsvpRoute from "@/app/e/[slug]/rsvp/page";
import * as settingsRoute from "@/app/e/[slug]/settings/page";

type Route = {
  generateMetadata: (props: never) => Promise<unknown>;
  default: (props: never) => Promise<unknown>;
};
const ROUTES = {
  event: eventRoute,
  guests: guestsRoute,
  rsvp: rsvpRoute,
  settings: settingsRoute,
} as unknown as Record<"event" | "guests" | "rsvp" | "settings", Route>;

const SLUG = "race";
const SECRET = "added-after-access-ended";
const OLD = "there-from-the-start";

/** Every value reachable from the rendered element, which is what the browser would receive. */
function serialize(element: unknown) {
  const seen = new WeakSet<object>();
  return JSON.stringify(element, (_key, value) => {
    if (typeof value !== "object" || value === null) return value;
    if (seen.has(value)) return undefined;
    seen.add(value);
    return value;
  });
}

const MOMENTS = ["duringSessionLookup", "afterEventRead"] as const;

async function request(
  page: keyof typeof ROUTES,
  change: (() => Promise<unknown>) | null = null,
  moment: (typeof MOMENTS)[number] = "duringSessionLookup"
) {
  m.memos.forEach((memo) => memo.clear());
  const props = () =>
    ({
      params: Promise.resolve({ slug: SLUG }),
      searchParams: Promise.resolve(page === "rsvp" ? { status: "GOING" } : {}),
    }) as never;
  // The event page reuses the read its metadata made, so that is its first event read.
  const readsInMetadata = page === "event" && moment === "afterEventRead";
  if (readsInMetadata) m[moment] = change;
  await ROUTES[page].generateMetadata(props());
  if (!readsInMetadata) m[moment] = change;
  try {
    return serialize(await ROUTES[page].default(props()));
  } catch (error) {
    // Being sent away is a valid answer. Anything else is a broken page, not a safe one.
    if (!/REDIRECT|NOT_FOUND/.test(String(error))) throw error;
    return String(error);
  } finally {
    expect(m[moment]).toBeNull();
  }
}

let eventId: string;
let fieldId: string;

const addGuest = (value: string) =>
  db.rSVP.create({
    data: {
      eventId,
      guestName: `Guest ${value}`,
      status: "GOING",
      responded: true,
      answers: { create: { rsvpFieldId: fieldId, value: `Answer ${value}` } },
      contacts: { create: { channel: "email", destination: `${value}@example.test` } },
    },
  });
const addComment = (value: string) =>
  db.comment.create({ data: { eventId, guestName: "Someone", body: value } });
const addQuestion = (value: string) =>
  db.rSVPField.create({ data: { eventId, label: value, fieldType: "TEXT", order: 1 } });
const restrict = (data: Parameters<typeof db.event.update>[0]["data"]) =>
  db.event.update({ where: { id: eventId }, data });

beforeEach(async () => {
  await truncateAll();
  const [host, cohost, guest] = await Promise.all(
    ["host", "cohost", "guest"].map((name) =>
      db.user.create({
        data: { email: `${name}@example.test`, role: name === "guest" ? "GUEST" : "HOST" },
      })
    )
  );
  const event = await db.event.create({
    data: {
      title: "Race",
      slug: SLUG,
      hostId: host.id,
      startAt: new Date("2099-01-01"),
      status: "PUBLISHED",
      visibility: "PUBLIC",
      coHosts: { create: { userId: cohost.id } },
      rsvpFields: { create: { label: `Question ${OLD}`, fieldType: "TEXT" } },
    },
    include: { rsvpFields: true },
  });
  eventId = event.id;
  fieldId = event.rsvpFields[0].id;
  await addGuest(OLD);
  await addComment(OLD);
  m.viewer = { id: guest.id, email: "guest@example.test", role: "GUEST" };
  m.duringSessionLookup = null;
  m.afterEventRead = null;
});

describe.each(MOMENTS)("access that ends while an event page is loading (%s)", (moment) => {
  const restrictions = [
    ["made private", { visibility: "PRIVATE" }],
    ["password-protected", { passwordHash: "hash" }],
  ] as const;
  const contents = [
    ["event", addComment],
    ["guests", addGuest],
    ["rsvp", addQuestion],
  ] as const;
  it.each(
    restrictions.flatMap(([name, restriction]) =>
      contents.map(([page, addSecret]) => ({ name, restriction, page, addSecret }))
    )
  )(
    "never sends a guest new content on the $page page once the event was $name",
    async ({ restriction, page, addSecret }) => {
      expect(await request(page)).toContain(OLD);

      const inFlight = await request(
        page,
        async () => {
          await restrict(restriction);
          await addSecret(SECRET);
        },
        moment
      );
      expect(inFlight).not.toContain(SECRET);
      expect(await request(page)).not.toContain(OLD);
    }
  );

  it.each(["event", "guests"] as const)(
    "never sends a guest the %s page's new names once the guest list is host-only",
    async (page) => {
      const inFlight = await request(
        page,
        async () => {
          await restrict({ guestListVis: "HOST_ONLY" });
          await addGuest(SECRET);
        },
        moment
      );
      expect(inFlight).not.toContain(SECRET);
      expect(await request(page)).not.toContain(`Guest ${OLD}`);
    }
  );

  it.each(["settings", "guests"] as const)(
    "never sends a removed co-host new answers or contacts on the %s page",
    async (page) => {
      const cohost = await db.user.findUniqueOrThrow({ where: { email: "cohost@example.test" } });
      m.viewer = { id: cohost.id, email: "cohost@example.test", role: "HOST" };
      expect(await request(page)).toContain(`Answer ${OLD}`);

      const inFlight = await request(
        page,
        async () => {
          await db.eventCoHost.deleteMany({ where: { eventId } });
          await addGuest(SECRET);
        },
        moment
      );
      expect(inFlight).not.toContain(SECRET);
      expect(await request(page)).not.toContain(`Answer ${OLD}`);
    }
  );
});

it("keeps the password hash and secret tokens out of the event and settings pages", async () => {
  const event = await db.event.update({
    where: { id: eventId },
    data: {
      passwordHash: "stored-hash",
      coHostInvitations: {
        create: {
          email: "next@example.test",
          token: "invitation-token",
          expiresAt: new Date("2099-01-01"),
        },
      },
    },
    include: { host: true, rsvps: true },
  });
  m.viewer = { id: event.hostId, email: event.host.email!, role: "HOST" };
  for (const page of ["event", "settings"] as const) {
    const sent = await request(page);
    expect(sent).toContain(OLD);
    for (const secret of ["stored-hash", "invitation-token", event.rsvps[0].editToken])
      expect(sent).not.toContain(secret);
  }
});
