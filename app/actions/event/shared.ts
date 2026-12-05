// Shared authorization helpers for the event action modules.
//
// Deliberately a plain module (no "use server"): Next.js 16 requires every
// export of a "use server" file to be an async server action, and these
// helpers must never be exposed as client-invocable endpoints. They are
// imported by the sibling feature modules only and are NOT re-exported from
// the ./index barrel, preserving the pre-split public API.
import { db } from "@/lib/db";
import { assertHost, assertHostOrCohost } from "@/lib/auth-guards";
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

// SEC-24: authorize an unauthenticated guest action by the secret per-RSVP
// editToken (which only the guest holds), not a public rsvpId + client-supplied
// name. Both the RSVP id and guestName are shipped to every viewer of the event
// page, so matching them proved nothing — anyone could act as any approved
// guest. Returns the approved RSVP (id + authoritative guestName) or null; the
// caller uses rsvp.guestName as the identity and never trusts a client name.
export async function findApprovedGuestByToken(
  editToken: string | undefined | null,
  eventId: string
) {
  if (!editToken) return null;
  return db.rSVP.findFirst({
    where: { editToken, eventId, approved: true },
    select: { id: true, guestName: true, status: true, responded: true },
  });
}
