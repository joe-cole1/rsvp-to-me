import { cookies } from "next/headers";
import { db } from "@/lib/db";
import { getSessionUser, type SessionUser } from "@/lib/session-user";
import { getUnlockSignature } from "@/lib/crypto";

/**
 * Minimal event shape required to evaluate the visibility/password gate.
 * Callers must select these fields (all scalars come back by default from
 * `findUnique`; `coHosts` must be explicitly included/selected).
 */
export type GateEvent = {
  id: string;
  status: string;
  visibility: string;
  passwordHash: string | null;
  rsvpEnabled: boolean;
  hostId: string;
  coHosts: { userId: string }[];
};

/**
 * The logged-in user's own RSVP, when they are a plain guest (not a host).
 * Shape mirrors what the event page needs downstream for guest display.
 */
type LoggedInUserRsvp = {
  id: string;
  guestName: string;
  editToken: string;
  status: string;
  responded: boolean;
  approved: boolean;
  _count: { answers: number };
};

type EventAccessDecision = "granted" | "password" | "private-blocked" | "not-found";

type EventAccess = {
  sessionUser: SessionUser | null;
  isHost: boolean;
  /** An ADMIN who neither owns nor co-hosts the event, granted the host view to moderate it. */
  isAdminModerating: boolean;
  isUnlocked: boolean;
  hasValidToken: boolean;
  isLoggedInGuest: boolean;
  loggedInUserRsvp: LoggedInUserRsvp | null;
  decision: EventAccessDecision;
};

type ResolveEventAccessOptions = {
  /** RSVP editToken from the URL — lets INVITED guests through the private gate. */
  token?: unknown;
  /** `?preview=1` — host is intentionally viewing the guest experience. */
  isPreview?: boolean;
  /** `?admin=1` — an ADMIN is moderating this event. */
  admin?: boolean;
};

/**
 * Single source of truth for the `/e/[slug]` visibility + password gate.
 *
 * Access is granted to hosts/co-hosts, moderating admins, holders of the
 * signed unlock cookie, valid-token invitees, and the logged-in guest who
 * already has an RSVP on the event. Everyone else is blocked on PRIVATE
 * events (or offered the password form) and on password-protected events.
 *
 * `decision`:
 *   - "granted"         → render/serve the resource
 *   - "password"        → offer the PasswordGate (a valid access path exists)
 *   - "private-blocked" → PRIVATE with no password path; deny outright
 *   - "not-found"       → DRAFT event for anyone other than its host, co-host, or moderating admin
 */
export async function resolveEventAccess(
  event: GateEvent,
  slug: string,
  opts: ResolveEventAccessOptions = {}
): Promise<EventAccess> {
  const { isPreview = false, admin = false } = opts;
  const token = typeof opts.token === "string" ? opts.token : undefined;

  const sessionUser = await getSessionUser();
  const isHostOwner = sessionUser?.id === event.hostId;
  const isCohost = event.coHosts.some((ch) => ch.userId === sessionUser?.id);
  const isAdminModerating =
    !isPreview && sessionUser?.role === "ADMIN" && admin && !isHostOwner && !isCohost;
  const isHost = !isPreview && (isHostOwner || isCohost || isAdminModerating);

  // Draft events are visible only to organizers (hosts, co-hosts, moderating admins).
  // Return before reading unlock cookies or RSVP tokens so neither can open a draft (#1042).
  if (event.status === "DRAFT" && !isHost) {
    return {
      sessionUser,
      isHost: false,
      isAdminModerating: false,
      isUnlocked: false,
      hasValidToken: false,
      isLoggedInGuest: false,
      loggedInUserRsvp: null,
      decision: "not-found",
    };
  }

  // Signed unlock cookie set after the guest enters the event password.
  const unlockedCookie = (await cookies()).get(`rsvp-unlocked-${slug}`)?.value;
  const isUnlocked = unlockedCookie === getUnlockSignature(slug, event.passwordHash);

  const rsvpEnabled = event.rsvpEnabled;

  // A URL token that maps to a real RSVP lets INVITED guests through.
  // Disabled when RSVPs are turned off so dormant RSVPs cannot bypass a PRIVATE gate.
  const hasValidToken =
    rsvpEnabled && token
      ? !!(await db.rSVP.findFirst({
          where: { editToken: token, eventId: event.id },
          select: { id: true },
        }))
      : false;

  // A logged-in guest with an existing RSVP on this event bypasses the gate.
  const loggedInUserRsvp =
    rsvpEnabled && !isHost && !token && sessionUser?.id
      ? await db.rSVP.findFirst({
          where: { userId: sessionUser.id, eventId: event.id },
          select: {
            id: true,
            guestName: true,
            editToken: true,
            status: true,
            responded: true,
            approved: true,
            _count: { select: { answers: true } },
          },
        })
      : null;
  const isLoggedInGuest = !!loggedInUserRsvp;

  let decision: EventAccessDecision = "granted";
  if (
    event.visibility === "PRIVATE" &&
    !isHost &&
    !isUnlocked &&
    !hasValidToken &&
    !isLoggedInGuest
  ) {
    // Password is a valid access path when configured; otherwise deny outright.
    decision = event.passwordHash ? "password" : "private-blocked";
  } else if (event.passwordHash && !isHost && !isUnlocked) {
    decision = "password";
  }

  return {
    sessionUser,
    isHost,
    isAdminModerating,
    isUnlocked,
    hasValidToken,
    isLoggedInGuest,
    loggedInUserRsvp,
    decision,
  };
}

/** The event fields `canGuestParticipate` reads. */
export type ParticipationEvent = GateEvent & { slug: string };

/**
 * #979: the one rule for a guest action that adds participation (a vote, a
 * write-in option, a potluck claim, a comment). The event must be published and
 * the viewer must pass the same visibility/password gate as the event page, so
 * an RSVP identity never replaces it. Info-only events ignore dormant RSVP
 * tokens inside `resolveEventAccess`. Callers let hosts and co-hosts through
 * before asking. Removing one's own vote or claim is deliberately not gated
 * here (see `findOwnedRsvpIds` in `app/actions/event/shared.ts`).
 */
export async function canGuestParticipate(
  event: ParticipationEvent,
  { token }: { token?: unknown }
): Promise<boolean> {
  if (event.status !== "PUBLISHED") return false;
  return (await resolveEventAccess(event, event.slug, { token })).decision === "granted";
}
