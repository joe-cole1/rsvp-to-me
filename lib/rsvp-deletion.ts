import "server-only";
import type { Prisma } from "@/app/generated/prisma/client";
import { db } from "@/lib/db";

/**
 * Delete RSVPs together with the poll votes and potluck claims made with them
 * (#969). `PollVote.rsvpId` and `PotluckClaim.rsvpId` have no foreign key, so
 * without this a deleted RSVP's votes kept counting (with the guest's name) and
 * its claims kept their potluck slots reserved with no way to release them.
 * Answers, plus-ones, check-ins and notification rows cascade from the RSVP.
 *
 * Every path that deletes RSVPs goes through here. Pass a transaction client to
 * join a larger transaction; returns how many RSVPs were deleted.
 */
export async function deleteRsvpsWithLinkedRows(
  tx: Prisma.TransactionClient,
  where: Prisma.RSVPWhereInput
): Promise<number> {
  const rsvps = await tx.rSVP.findMany({ where, select: { id: true } });
  const ids = rsvps.map((r) => r.id);
  if (ids.length === 0) return 0;
  await tx.pollVote.deleteMany({ where: { rsvpId: { in: ids } } });
  await tx.potluckClaim.deleteMany({ where: { rsvpId: { in: ids } } });
  const deleted = await tx.rSVP.deleteMany({ where: { id: { in: ids } } });
  return deleted.count;
}

/** {@link deleteRsvpsWithLinkedRows} in its own transaction. */
export function deleteRsvps(where: Prisma.RSVPWhereInput): Promise<number> {
  return db.$transaction((tx) => deleteRsvpsWithLinkedRows(tx, where));
}
