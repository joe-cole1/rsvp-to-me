import type { Prisma } from "@/app/generated/prisma/client";
import { db } from "@/lib/db";

/**
 * Authentication changes retire matching notification proof, never event contacts and
 * never channel consent: the person keeps receiving at contacts their events still hold.
 */
export async function retireChangedAccountConnection(
  userId: string,
  channel: string,
  oldDestination: string | null,
  client?: Prisma.TransactionClient
) {
  if (!oldDestination) return;
  const retire = async (tx: Prisma.TransactionClient) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`profile:${userId}`}, 0))`;
    const connection = await tx.notificationConnection.findFirst({
      where: { userId, channel, destination: oldDestination, revokedAt: null },
    });
    if (!connection) return;
    await tx.notificationConnection.update({
      where: { id: connection.id },
      data: { status: "REVOKED", revokedAt: new Date(), generation: { increment: 1 } },
    });
    await tx.notificationBinding.updateMany({
      where: { connectionId: connection.id },
      data: { revokedAt: new Date() },
    });
    await tx.notificationChallenge.updateMany({
      where: { userId, channel, usedAt: null },
      data: { usedAt: new Date() },
    });
  };
  return client ? retire(client) : db.$transaction(retire);
}

const RETENTION_MS = 24 * 60 * 60 * 1000;

/** Challenges hold private destinations; keep them only while they can matter. */
export async function purgeNotificationChallenges(now = new Date()) {
  // First, because it cascades to the connections' own challenges.
  await db.notificationConnection.deleteMany({
    where: { channel: "apprise", status: "PENDING", expiresAt: { lte: now } },
  });
  const cutoff = new Date(now.getTime() - RETENTION_MS);
  const spent = { OR: [{ usedAt: { lt: cutoff } }, { expiresAt: { lt: cutoff } }] };
  const [challenges, rsvpChallenges] = await Promise.all([
    db.notificationChallenge.deleteMany({ where: spent }),
    db.rsvpContactChallenge.deleteMany({ where: spent }),
    db.magicToken.deleteMany({ where: spent }),
    db.authFlow.deleteMany({ where: { expiresAt: { lt: cutoff } } }),
    db.authTransaction.deleteMany({ where: { expiresAt: { lte: now } } }),
    db.welcomeReference.deleteMany({ where: { expiresAt: { lt: now } } }),
    // Unconfirmed recovery codes, and the record of used ones after 90 days.
    db.adminRecoveryCode.deleteMany({
      where: {
        OR: [
          { confirmedAt: null, createdAt: { lt: cutoff } },
          { usedAt: { lt: new Date(now.getTime() - 90 * RETENTION_MS) } },
        ],
      },
    }),
  ]);
  return challenges.count + rsvpChallenges.count;
}
