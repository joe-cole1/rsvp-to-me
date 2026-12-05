import "server-only";
import { db } from "@/lib/db";

/**
 * Move one browser's anonymous poll votes on an event onto the guest's new RSVP.
 *
 * Votes the RSVP has already cast win: the browser's anonymous vote for the same
 * option is dropped rather than duplicated. Everything runs in one transaction
 * (#954 L2), so a failure at any step leaves every anonymous vote as it was.
 */
export async function linkAnonymousPollVotes({
  rsvpId,
  eventId,
  voterTokenHash,
  voterName,
}: {
  rsvpId: string;
  eventId: string;
  voterTokenHash: string;
  voterName: string;
}) {
  await db.$transaction(async (tx) => {
    const existingRsvpVotes = await tx.pollVote.findMany({
      where: { rsvpId, poll: { eventId } },
      select: { pollOptionId: true },
    });
    const existingOptionIds = existingRsvpVotes.map((v) => v.pollOptionId);
    if (existingOptionIds.length > 0) {
      await tx.pollVote.deleteMany({
        where: {
          voterTokenHash,
          rsvpId: null,
          pollOptionId: { in: existingOptionIds },
        },
      });
    }
    await tx.pollVote.updateMany({
      where: {
        voterTokenHash,
        rsvpId: null,
        poll: { eventId },
      },
      data: {
        rsvpId,
        voterTokenHash: null,
        voterName,
      },
    });
  });
}
