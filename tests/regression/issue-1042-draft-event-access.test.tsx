// @vitest-environment jsdom
// Issue #1042 — Draft events opened at their normal URL for anyone (signed out,
// signed in, password-unlocked, or holding an RSVP token), exposing event details,
// guest names, and comments. `resolveEventAccess()` never checked `event.status`,
// and `app/e/[slug]/page.tsx`, `guests/page.tsx`, `rsvp/page.tsx`,
// `verifyEventPassword()`, and `getRequestEventLocale()` did not hide `DRAFT`.
//
// Fix: require `status` on `GateEvent`, return `decision: "not-found"` from
// `resolveEventAccess()` for `DRAFT` events when the viewer is not a host,
// co-host, or moderating admin (before reading cookies or RSVP tokens), return
// `notFound()` from the three routes before any redirect, return "Event not
// found." from `verifyEventPassword()`, and ignore `DRAFT` in
// `getRequestEventLocale()`.

import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getUnlockSignature } from "@/lib/crypto";

const m = vi.hoisted(() => ({
  user: null as null | {
    id: string;
    role: "GUEST" | "HOST" | "ADMIN";
    name?: string | null;
    email?: string | null;
    avatarUrl?: string | null;
  },
  event: null as Record<string, unknown> | null,
  rsvp: null as Record<string, unknown> | null,
  cookies: new Map<string, string>(),
  headers: new Map<string, string>(),
  cookieSet: vi.fn(),
  rsvpFindFirst: vi.fn(),
  rsvpFindUnique: vi.fn(),
  eventPageRendered: vi.fn(),
  guestListRendered: vi.fn(),
  rsvpFlowRendered: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (m.cookies.has(name) ? { value: m.cookies.get(name)! } : undefined),
    set: m.cookieSet,
  }),
  headers: async () => ({
    get: (name: string) => m.headers.get(name.toLowerCase()) ?? null,
  }),
}));
vi.mock("@/lib/session-user", () => ({ getSessionUser: async () => m.user }));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: vi.fn().mockResolvedValue({ success: true }) }));
vi.mock("@/lib/clientIp", () => ({
  isTrustedIpConfigured: () => false,
  getClientIp: async () => "127.0.0.1",
}));
vi.mock("@/lib/config", () => ({
  getChannelConfig: async () => ({ email: true, sms: false }),
}));
vi.mock("@/lib/apprise/telegram", () => ({ isTelegramOffered: async () => false }));
vi.mock("@/lib/effect-catalog", () => ({ resolveEventEffect: async () => null }));
vi.mock("@/lib/poll-voter-token", () => ({ readPollVoterTokenHash: async () => null }));
vi.mock("@/lib/db", () => ({
  db: {
    event: {
      findUnique: async () => m.event,
      findMany: async () => [],
    },
    systemConfig: {
      findUnique: async () => null,
    },
    rSVP: {
      findFirst: (...args: unknown[]) => m.rsvpFindFirst(...args),
      findUnique: (...args: unknown[]) => m.rsvpFindUnique(...args),
      findMany: async () => [],
    },
    invitation: {
      findMany: async () => [],
    },
    questionnaireSubmission: {
      findUnique: async () => null,
    },
  },
}));
vi.mock("@/lib/editor-icon-summaries", () => ({
  getEditorIconSummaries: async () => [],
}));
vi.mock("@/i18n/installation", () => ({
  getInstallationLocale: async () => "en-US",
}));
vi.mock("@/app/actions/event", () => ({
  getActiveThemePresets: async () => [],
}));
vi.mock("@/components/event/SettingsPage", () => ({
  SettingsPage: (props: { event: { title: string } }) => (
    <div data-testid="settings-page">{props.event.title}</div>
  ),
}));
vi.mock("@/components/event/EventPage", () => ({
  EventPage: (props: { isHost: boolean; event: { title: string } }) => {
    m.eventPageRendered(props);
    return <div data-testid="event-page">{props.event.title}</div>;
  },
}));
vi.mock("@/components/event/GuestListFilter", () => ({
  GuestListFilter: (props: { isHost: boolean }) => {
    m.guestListRendered(props);
    return <div data-testid="guest-list">{props.isHost ? "host" : "guest"}</div>;
  },
}));
vi.mock("@/components/event/EventAtmosphere", () => ({ EventAtmosphere: () => null }));
vi.mock("@/components/event/event-page/EventTitleBlock", () => ({
  EventTitleBlock: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock("@/components/rsvp/RsvpFlow", () => ({
  RsvpFlow: (props: { event: { title: string }; organizerOverride?: boolean }) => {
    m.rsvpFlowRendered(props);
    return <div data-testid="rsvp-flow">{props.event.title}</div>;
  },
}));

import { render } from "@testing-library/react";
import EventRoute from "@/app/e/[slug]/page";
import GuestListPage from "@/app/e/[slug]/guests/page";
import RsvpPage from "@/app/e/[slug]/rsvp/page";
import EventSettingsRoute, {
  generateMetadata as settingsGenerateMetadata,
} from "@/app/e/[slug]/settings/page";
import { verifyEventPassword } from "@/app/actions/event/rsvp";
import { resolveEventAccess } from "@/lib/eventAccess";
import { getRequestEventLocale } from "@/i18n/event-locale";
import { EVENT_SLUG_HEADER } from "@/i18n/event-slug-header";

const HOST_ID = "host-1";
const COHOST_ID = "cohost-1";
const ADMIN_ID = "admin-1";
const GUEST_ID = "guest-1";
const SLUG = "spring-picnic";
const PASSWORD_HASH = "$2b$10$aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function makeDraftEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: "evt-draft",
    slug: SLUG,
    title: "Secret Draft Picnic",
    description: "Private draft details",
    status: "DRAFT",
    visibility: "PUBLIC",
    passwordHash: PASSWORD_HASH,
    rsvpEnabled: true,
    uiLocale: "de-DE",
    guestListVis: "PUBLIC",
    hostId: HOST_ID,
    startAt: new Date(Date.now() + 86_400_000 * 7),
    endAt: null,
    rsvpDeadline: null,
    allowEditAfterDeadline: false,
    maybeEnabled: true,
    plusOneAllowed: true,
    plusOneMax: 2,
    plusOneNamesRequired: false,
    questionnaireEnabled: false,
    locationName: "Secret Park",
    timezone: "UTC",
    theme: null,
    host: { id: HOST_ID, name: "Host", email: "host@example.test", avatarUrl: null },
    coHosts: [
      {
        id: "ch-1",
        userId: COHOST_ID,
        displayName: "Cohost",
        user: { name: "Cohost", email: "cohost@example.test" },
      },
    ],
    infoSections: [],
    rsvpFields: [],
    rsvps: [],
    updates: [],
    potluckItems: [],
    comments: [],
    activityEvents: [],
    polls: [],
    coHostInvitations: [],
    questionnaireSubmissions: [],
    _count: { rsvps: 0, invitations: 0 },
    ...overrides,
  };
}

function routeProps(searchParams: Record<string, string | string[]> = {}) {
  return {
    params: Promise.resolve({ slug: SLUG }),
    searchParams: Promise.resolve(searchParams),
  };
}

describe("#1042: draft events are restricted strictly to their organizers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.user = null;
    m.event = makeDraftEvent();
    m.rsvp = {
      id: "rsvp-1",
      eventId: "evt-draft",
      guestName: "Alice",
      editToken: "draft-token",
      status: "GOING",
      responded: true,
      approved: true,
      plusOneCount: 0,
      note: null,
      plusOneGuests: [],
      contacts: [],
      answers: [],
      createdAt: new Date(),
      user: { avatarUrl: null },
      checkIn: null,
      _count: { answers: 0 },
    };
    m.cookies.clear();
    m.headers.clear();
    m.rsvpFindFirst.mockResolvedValue(null);
    m.rsvpFindUnique.mockResolvedValue(m.rsvp);
  });

  it.each<
    [
      string,
      null | { id: string; role: "GUEST" | "HOST" | "ADMIN" },
      Record<string, string>,
      boolean,
    ]
  >([
    ["signed-out visitor", null, {}, false],
    ["signed-in guest with RSVP", { id: GUEST_ID, role: "GUEST" }, {}, false],
    ["valid RSVP token holder", null, { token: "draft-token" }, false],
    ["valid password unlock cookie holder", null, {}, true],
    ["admin without moderation flag", { id: ADMIN_ID, role: "ADMIN" }, {}, false],
  ])("returns notFound() on draft routes for %s", async (_label, user, query, withCookie) => {
    m.user = user;
    if (withCookie) {
      m.cookies.set(`rsvp-unlocked-${SLUG}`, getUnlockSignature(SLUG, PASSWORD_HASH));
    }
    if (user || query.token) {
      m.rsvpFindFirst.mockResolvedValue(m.rsvp);
    }

    const access = await resolveEventAccess(m.event as never, SLUG, {
      token: query.token,
      admin: false,
    });
    expect(access).toMatchObject({
      decision: "not-found",
      isHost: false,
      isAdminModerating: false,
      isUnlocked: false,
      hasValidToken: false,
      isLoggedInGuest: false,
      loggedInUserRsvp: null,
    });
    expect(m.rsvpFindFirst).not.toHaveBeenCalled();

    const rsvpQuery: Record<string, string> = query.token ? query : { ...query, status: "GOING" };
    await expect(EventRoute(routeProps(query))).rejects.toThrow("NOT_FOUND");
    await expect(RsvpPage(routeProps(rsvpQuery))).rejects.toThrow("NOT_FOUND");

    // On GuestListPage, an ADMIN is always admitted as a moderator (role-based);
    // every other non-organizer receives notFound().
    if (user?.role === "ADMIN") {
      m.event = makeDraftEvent({ rsvps: [m.rsvp] });
      const guestView = render(await GuestListPage(routeProps(query)));
      expect(guestView.getByTestId("guest-list").textContent).toBe("host");
      guestView.unmount();
      m.guestListRendered.mockClear();
    } else {
      await expect(GuestListPage(routeProps(query))).rejects.toThrow("NOT_FOUND");
    }

    // Info-only draft events also return notFound() rather than redirecting to /e/[slug].
    m.event = makeDraftEvent({ rsvpEnabled: false });
    if (user?.role !== "ADMIN") {
      await expect(GuestListPage(routeProps(query))).rejects.toThrow("NOT_FOUND");
    }
    await expect(RsvpPage(routeProps({ ...query, status: "GOING" }))).rejects.toThrow("NOT_FOUND");

    expect(m.eventPageRendered).not.toHaveBeenCalled();
    expect(m.guestListRendered).not.toHaveBeenCalled();
    expect(m.rsvpFlowRendered).not.toHaveBeenCalled();
  });

  it("hides draft existence and title metadata from /e/[slug]/settings for non-organizers", async () => {
    const missingProps = {
      params: Promise.resolve({ slug: "does-not-exist" }),
      searchParams: Promise.resolve({}),
    };
    const draftProps = routeProps();

    for (const user of [null, { id: GUEST_ID, role: "GUEST" as const }]) {
      m.user = user;
      m.event = makeDraftEvent();
      const draftMeta = await settingsGenerateMetadata(draftProps);
      m.event = null;
      const missingMeta = await settingsGenerateMetadata(missingProps);
      expect(draftMeta).toEqual({});
      expect(draftMeta).toEqual(missingMeta);
    }

    // Signed-in non-organizers receive the exact same NOT_FOUND error for draft and missing events.
    m.user = { id: GUEST_ID, role: "GUEST" };
    m.event = makeDraftEvent();
    await expect(EventSettingsRoute(draftProps)).rejects.toThrow("NOT_FOUND");
    m.event = null;
    await expect(EventSettingsRoute(missingProps)).rejects.toThrow("NOT_FOUND");

    // Host, co-host, and admin still receive settings metadata and render SettingsPage.
    for (const user of [
      { id: HOST_ID, role: "HOST" as const },
      { id: COHOST_ID, role: "HOST" as const },
      { id: ADMIN_ID, role: "ADMIN" as const },
    ]) {
      m.user = user;
      m.event = makeDraftEvent();
      const meta = await settingsGenerateMetadata(draftProps);
      expect(String(meta.title ?? "")).toContain("Secret Draft Picnic");
      const view = render(await EventSettingsRoute(draftProps));
      expect(view.getByTestId("settings-page").textContent).toBe("Secret Draft Picnic");
      view.unmount();
    }
  });

  it("hides draft existence from verifyEventPassword and getRequestEventLocale", async () => {
    m.headers.set(EVENT_SLUG_HEADER, SLUG);
    expect(await getRequestEventLocale()).toBeNull();

    const result = await verifyEventPassword(SLUG, "secret");
    expect(result).toEqual({ success: false, error: "Event not found." });
    expect(m.cookieSet).not.toHaveBeenCalled();
  });

  it.each([
    ["host owner", { id: HOST_ID, role: "HOST" as const }, {}],
    ["co-host", { id: COHOST_ID, role: "HOST" as const }, {}],
    ["moderating admin", { id: ADMIN_ID, role: "ADMIN" as const }, { admin: "1" }],
  ])("allows %s to open the draft event, guest list, and RSVP pages", async (_label, user, qp) => {
    m.user = user;
    m.event = makeDraftEvent({ rsvps: [m.rsvp] });
    const eventView = render(await EventRoute(routeProps(qp)));
    expect(eventView.getByTestId("event-page").textContent).toBe("Secret Draft Picnic");
    eventView.unmount();

    const guestView = render(await GuestListPage(routeProps()));
    expect(guestView.getByTestId("guest-list").textContent).toBe("host");
    guestView.unmount();

    const rsvpView = render(await RsvpPage(routeProps({ organizerRsvp: "rsvp-1" })));
    expect(rsvpView.getByTestId("rsvp-flow").textContent).toBe("Secret Draft Picnic");
    rsvpView.unmount();
  });
});

// v3.0.0 final QC: the RSVP page failed on a repeated query parameter. It now counts as missing.
describe("repeated query parameters", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.user = null;
    m.cookies.clear();
    m.headers.clear();
    m.event = makeDraftEvent({ status: "PUBLISHED", passwordHash: null });
    m.rsvpFindFirst.mockResolvedValue(null);
  });

  it("open the event page without a token", async () => {
    render(await EventRoute(routeProps({ token: ["a", "b"] })));
    expect(m.eventPageRendered).toHaveBeenCalledOnce();
    expect(m.rsvpFindFirst).not.toHaveBeenCalled();
  });

  it("open the RSVP page without a token, or return to the event without a status", async () => {
    render(await RsvpPage(routeProps({ token: ["a", "b"], status: "GOING" })));
    expect(m.rsvpFlowRendered).toHaveBeenCalledOnce();
    await expect(RsvpPage(routeProps({ status: ["GOING", "NO"] }))).rejects.toThrow(
      `REDIRECT /e/${SLUG}`
    );
    expect(m.rsvpFindFirst).not.toHaveBeenCalled();
    expect(m.rsvpFindUnique).not.toHaveBeenCalled();
  });
});
