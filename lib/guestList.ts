// Serialization for the guest-list page. The stripping here is security
// critical: the client component visually hides host-only fields, but anything
// serialized into the RSC payload is readable by every visitor who inspects the
// page. Omit editToken for every viewer. For non-hosts also omit guestEmail /
// guestPhone (contact-info leak), and questionnaire answers (private responses).

import { GUEST_COUNT_CAP, type GuestStatusDisplay } from "@/lib/guestRsvpDisplay";
import { maskContactName, publicName } from "@/lib/public-name";

export type RsvpStatus = "GOING" | "MAYBE" | "NO" | "INVITED";

export type GuestListRsvpInput = {
  id: string;
  guestName: string;
  guestEmail: string | null;
  guestPhone: string | null;
  status: RsvpStatus;
  plusOneCount: number;
  note: string | null;
  createdAt: Date;
  answers: { value: string; rsvpField: { label: string; fieldType?: string } }[];
  plusOneGuests: { name: string }[];
  editToken?: string;
  user: { avatarUrl: string | null } | null;
  checkIn?: { checkedInAt: Date; checkedInBy: string | null } | null;
};

type SerializedGuestRsvp = {
  id: string;
  guestName: string;
  guestEmail: string | null;
  guestPhone: string | null;
  status: RsvpStatus;
  plusOneCount: number;
  note: string | null;
  createdAt: string;
  answers: { label: string; value: string; fieldType?: string }[];
  plusOneGuests: string[];
  user: { avatarUrl: string | null } | null;
  checkIn: { checkedInAt: string; checkedInBy: string | null } | null;
};

/** The event's guest-list visibility setting. */
export type GuestListVisibility = "ALL" | "GUESTS_ONLY" | "HOST_ONLY";

/** How the current viewer relates to the event, for guest-list gating. */
export type GuestListViewer = {
  isHost: boolean;
  /** Logged-in user who already has an RSVP on this event. */
  isLoggedInGuest: boolean;
  /** Presented a valid per-RSVP editToken for this event. */
  hasValidToken: boolean;
};

/**
 * SEC-33: authorize access to the dedicated `/e/[slug]/guests` full guest-list
 * page. Hosts/co-hosts/admins always see it. `GUESTS_ONLY` additionally admits
 * the event's own guests — a logged-in guest with an RSVP or a valid token —
 * but never an anonymous visitor. `HOST_ONLY` is hosts only. `ALL` is anyone
 * who already cleared the visibility/password gate.
 *
 * Callers must run the `resolveEventAccess` gate first; this only layers the
 * guest-list-visibility rule on top of an already-granted viewer.
 */
export function canViewGuestListPage(
  guestListVis: GuestListVisibility | string,
  { isHost, isLoggedInGuest, hasValidToken }: GuestListViewer
): boolean {
  if (isHost) return true;
  if (guestListVis === "HOST_ONLY") return false;
  if (guestListVis === "GUESTS_ONLY") return isLoggedInGuest || hasValidToken;
  return true; // "ALL"
}

/**
 * SEC-32: minimal structural shape of the fields `stripHostOnlyEventData`
 * touches. Kept generic so the huge Prisma event payload passed to the event
 * page's Client Component satisfies it structurally.
 */
type StrippableEvent = {
  guestListVis: GuestListVisibility | string;
  host: { name?: string | null; email: string | null };
  coHosts: { user: { name?: string | null; email: string | null } }[];
  rsvps: { guestName: string }[];
  comments?: { guestName: string; replies: { guestName: string }[] }[];
  invitedGuests?: InvitedGuestName[];
  invitedCount?: number;
  activityEvents?: ActivityForProjection[];
  potluckItems?: { claims: { guestName: string; isMine?: boolean }[] }[];
  polls?: {
    hideVoters: boolean;
    options: {
      creatorName: string | null;
      votes: { voterName: string; isMine?: boolean }[];
    }[];
  }[];
};

/** The only fields an Invited guest ever exposes to other guests. */
type InvitedGuestName = { id: string; guestName: string };

/**
 * #811: Invited guests (host-added, no reply yet) cross the client boundary
 * only as far as the event's Invited display allows. Names ship only when the
 * names show, and a count ships only when the count shows; a "3+" cap ships
 * no more than the cap. Contact details and edit tokens never ship here.
 */
export function invitedGuestsForViewer(
  display: GuestStatusDisplay,
  rows: InvitedGuestName[]
): { invitedGuests: InvitedGuestName[]; invitedCount: number } {
  const count =
    display.count === "HIDDEN"
      ? 0
      : display.count === "CAPPED"
        ? Math.min(rows.length, GUEST_COUNT_CAP)
        : rows.length;
  return {
    invitedGuests:
      display.list === "HIDDEN" ? [] : rows.map(({ id, guestName }) => ({ id, guestName })),
    invitedCount: count,
  };
}

/**
 * Older releases stored an address or a phone number as the name of someone without one.
 * Guests get those rows masked. An empty name was withheld on purpose and stays empty.
 */
export function withPublicGuestName<T extends { guestName: string }>(row: T): T {
  return { ...row, guestName: publicGuestName(row.guestName) };
}

function publicGuestName(name: string): string {
  return name && maskContactName(name, "Guest");
}

const RSVP_IDENTITY_ACTIVITY_TYPES = new Set([
  "rsvp_new",
  "rsvp_update",
  "rsvp_delete",
  "guest_invite",
  "potluck_claim",
  "potluck_unclaim",
  "poll_vote",
  "poll_vote_retracted",
  "poll_option_add",
]);

const ATTENDANCE_ACTIVITY_TYPES = new Set(["check_in", "check_in_undo", "walk_in"]);

/** Shared by the event page and dashboard activity boundary. */
export function canViewActivity(
  type: string,
  guestListVis: string,
  viewer: GuestListViewer
): boolean {
  return (
    viewer.isHost ||
    (!ATTENDANCE_ACTIVITY_TYPES.has(type) &&
      (canViewGuestListPage(guestListVis, viewer) || !RSVP_IDENTITY_ACTIVITY_TYPES.has(type)))
  );
}

/** An activity row as both feeds read it, with its poll's current anonymity. */
type ActivityForProjection = {
  id: string;
  type: string;
  actorName: string | null;
  detail: string;
  createdAt: Date;
  pollId: string | null;
  poll: { hideVoters: boolean } | null;
};

/** The only activity fields that cross into either feed's client payload. */
export type PublicActivity = {
  id: string;
  type: string;
  actorName: string | null;
  detail: string;
  createdAt: Date;
};

const POLL_VOTE_ACTIVITY_TYPES = new Set(["poll_vote", "poll_vote_retracted"]);

/**
 * #980: the one activity projection for the event page and the dashboard.
 * Hosts and co-hosts get every row (minus the poll link). Everyone else gets
 * `canViewActivity` first; then a vote or retraction on a poll that hides
 * voters now, or that cannot be attributed (no `pollId`: older rows and deleted
 * polls), is dropped, and a write-in on such a poll keeps its row but loses its
 * author. Following the poll's current setting means switching a poll to hidden
 * also hides its earlier vote activity. A stored name that is an address or a
 * phone number is masked, also where it starts the sentence; the rest of the
 * sentence can hold a guest's own words and is never searched.
 */
export function projectActivityForViewer(
  activity: ActivityForProjection,
  guestListVis: string,
  viewer: GuestListViewer
): PublicActivity | null {
  const { id, type, actorName, detail, createdAt } = activity;
  if (viewer.isHost) return { id, type, actorName, detail, createdAt };
  if (!canViewActivity(type, guestListVis, viewer)) return null;
  const pollHidesVoters = activity.pollId === null || !activity.poll || activity.poll.hideVoters;
  if (POLL_VOTE_ACTIVITY_TYPES.has(type) && pollHidesVoters) return null;
  const publicActor = actorName && publicGuestName(actorName);
  const row: PublicActivity = {
    id,
    type,
    actorName: publicActor,
    detail:
      actorName && publicActor !== actorName && detail.startsWith(actorName)
        ? publicActor + detail.slice(actorName.length)
        : detail,
    createdAt,
  };
  if (type === "poll_option_add" && pollHidesVoters) return { ...row, actorName: null };
  return row;
}

/** `stripHostOnlyEventData`'s result: `E`, with activity rows projected. */
type StrippedEvent<E extends StrippableEvent> = E extends {
  activityEvents: ActivityForProjection[];
}
  ? Omit<E, "activityEvents"> & { activityEvents: PublicActivity[] }
  : E;

function projectActivities(
  activities: ActivityForProjection[],
  guestListVis: string,
  viewer: GuestListViewer
): PublicActivity[] {
  return activities.flatMap((activity) => {
    const row = projectActivityForViewer(activity, guestListVis, viewer);
    return row ? [row] : [];
  });
}

/**
 * SEC-32 / SEC-39: remove restricted data before an event object is serialized into the
 * RSC payload of the public event page (a Client Component boundary — every
 * field ships to anyone who can load the page, not just what the UI renders).
 * For non-hosts:
 *   - null out host/co-host email (contact-info PII) and give people without a
 *     profile name the part before the @ instead;
 *   - mask names that older releases stored as an address or a phone number;
 *   - empty the approved guest list whenever the guest-list visibility gate
 *     would hide it in the UI (`guestListVis !== "ALL"`), so hidden rows aren't
 *     shipped behind a render-only guard.
 *   - empty the Invited names and count under the same gate;
 *   - remove RSVP identity activity whenever the same viewer cannot see the
 *     guest list, and always remove host-only attendance activity.
 *   - redact poll voter/creator names when voters are hidden or the viewer
 *     cannot see the guest list, retaining the viewer's own vote name.
 *   - project activity through `projectActivityForViewer` (#980).
 * Hosts get the object unchanged apart from that activity projection, which
 * only drops the internal poll link.
 */
export function stripHostOnlyEventData<E extends StrippableEvent>(
  event: E,
  viewer: GuestListViewer
): StrippedEvent<E> {
  const activity = event.activityEvents
    ? { activityEvents: projectActivities(event.activityEvents, event.guestListVis, viewer) }
    : {};
  if (viewer.isHost) return { ...event, ...activity } as StrippedEvent<E>;

  const canSeeGuestNames = canViewGuestListPage(event.guestListVis, viewer);

  return {
    ...event,
    host: { ...event.host, name: publicName(event.host, null), email: null },
    coHosts: event.coHosts.map((ch) => ({
      ...ch,
      user: { ...ch.user, name: publicName(ch.user, null), email: null },
    })),
    rsvps: event.guestListVis === "ALL" ? event.rsvps.map(withPublicGuestName) : [],
    ...(event.comments
      ? {
          comments: event.comments.map((comment) => ({
            ...withPublicGuestName(comment),
            replies: comment.replies.map(withPublicGuestName),
          })),
        }
      : {}),
    ...(event.invitedGuests !== undefined || event.invitedCount !== undefined
      ? {
          invitedGuests:
            event.guestListVis === "ALL"
              ? (event.invitedGuests ?? []).map(withPublicGuestName)
              : [],
          invitedCount: event.guestListVis === "ALL" ? (event.invitedCount ?? 0) : 0,
        }
      : {}),
    ...(event.potluckItems
      ? {
          potluckItems: event.potluckItems.map((item) => ({
            ...item,
            claims: item.claims.map((claim) => ({
              ...claim,
              guestName: canSeeGuestNames || claim.isMine ? publicGuestName(claim.guestName) : "",
            })),
          })),
        }
      : {}),
    ...(event.polls
      ? {
          polls: event.polls.map((poll) => {
            const showNames = canSeeGuestNames && !poll.hideVoters;
            return {
              ...poll,
              options: poll.options.map((option) => ({
                ...option,
                creatorName:
                  showNames && option.creatorName ? publicGuestName(option.creatorName) : null,
                votes: option.votes.map((vote) => ({
                  ...vote,
                  voterName: showNames || vote.isMine ? publicGuestName(vote.voterName) : "",
                })),
              })),
            };
          }),
        }
      : {}),
    ...activity,
  } as StrippedEvent<E>;
}

/**
 * Serialize an RSVP row for the guest-list client component, stripping
 * host-only fields when `isHost` is false. `note` stays visible to everyone
 * (it is shown publicly on the event page too).
 */
export function serializeGuestRsvp(r: GuestListRsvpInput, isHost: boolean): SerializedGuestRsvp {
  return {
    id: r.id,
    guestName: isHost ? r.guestName : publicGuestName(r.guestName),
    guestEmail: isHost ? r.guestEmail : null,
    guestPhone: isHost ? r.guestPhone : null,
    status: r.status,
    plusOneCount: r.plusOneCount,
    note: r.note,
    createdAt: r.createdAt.toISOString(),
    answers: isHost
      ? r.answers.map((a) => ({
          label: a.rsvpField.label,
          value: a.value,
          ...(a.rsvpField.fieldType ? { fieldType: a.rsvpField.fieldType } : {}),
        }))
      : [],
    plusOneGuests: r.plusOneGuests.map((g) => g.name),
    user: r.user,
    checkIn:
      isHost && r.checkIn
        ? { checkedInAt: r.checkIn.checkedInAt.toISOString(), checkedInBy: r.checkIn.checkedInBy }
        : null,
  };
}
