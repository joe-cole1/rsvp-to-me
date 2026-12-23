// Shared authorization helpers for the event action modules.
//
// Deliberately a plain module (no "use server"): Next.js 16 requires every
// export of a "use server" file to be an async server action, and these
// helpers must never be exposed as client-invocable endpoints. They are
// imported by the sibling feature modules only and are NOT re-exported from
// the ./index barrel, preserving the pre-split public API.
import { db } from "@/lib/db";
import { assertHost, assertHostOrCohost } from "@/lib/auth-guards";
import { publicName } from "@/lib/public-name";
import type { SessionData } from "@/lib/session";

export { assertHost, assertHostOrCohost };

// Non-throwing counterpart of assertHostOrCohost for guest actions that hosts may
// also perform: true for the owner, a co-host or an administrator.
export function isHostOrCohost(
  session: SessionData | null,
  event: { hostId: string; coHosts: { userId: string }[] }
): boolean {
  if (!session) return false;
  return (
    session.role === "ADMIN" ||
    event.hostId === session.userId ||
    event.coHosts.some((coHost) => coHost.userId === session.userId)
  );
}

/**
 * The name guests see for a host's or co-host's action. `session.email` is not a name: it
 * holds the full address, or the phone number of an account without an address. Callers run
 * this with the activity log, whose errors never undo the saved change.
 */
export async function actingHostName(userId: string): Promise<string> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { name: true, email: true },
  });
  return publicName(user, "Host");
}

// SEC-24: authorize an unauthenticated guest action by the secret per-RSVP
// editToken (which only the guest holds), not a public rsvpId + client-supplied
// name. Both the RSVP id and guestName are shipped to every viewer of the event
// page, so matching them proved nothing — anyone could act as any approved
// guest. Returns the approved RSVP (id + authoritative guestName) or null; the
// caller uses rsvp.guestName as the identity and never trusts a client name.
export async function findApprovedGuestByToken(editToken: unknown, eventId: string) {
  if (typeof editToken !== "string" || !editToken) return null;
  return db.rSVP.findFirst({
    where: { editToken, eventId, approved: true },
    select: { id: true, guestName: true, status: true, responded: true },
  });
}

/**
 * #979 owner cleanup: the RSVPs on this event that the caller proves they own,
 * by the secret edit token or by the signed-in account the RSVP is linked to.
 *
 * A guest may always retract their own vote or release their own claim, so
 * removal checks only this ownership (plus the voter cookie for open-poll
 * votes). Approval, response status, publication, info-only mode and the access
 * gate are deliberately not checked: removing your own data must survive a host
 * withdrawing access, cancelling the event, or switching it to info-only.
 * Callers still refuse DELETED events. Adding participation goes through
 * `canGuestParticipate` instead.
 */
export async function findOwnedRsvpIds(
  eventId: string,
  { editToken, userId }: { editToken?: unknown; userId?: string | null }
): Promise<{ provenByToken: boolean; rsvpIds: string[] }> {
  const byToken =
    typeof editToken === "string" && editToken
      ? await db.rSVP.findFirst({ where: { editToken, eventId }, select: { id: true } })
      : null;
  const byAccount = userId
    ? await db.rSVP.findMany({ where: { eventId, userId }, select: { id: true } })
    : [];
  const rsvpIds = [...new Set([byToken?.id, ...byAccount.map((row) => row.id)])].filter(
    (id): id is string => !!id
  );
  return { provenByToken: !!byToken, rsvpIds };
}
