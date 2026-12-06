import { db } from "./db";
import type { Prisma } from "@/app/generated/prisma/client";

/**
 * Serialize guest RSVP rule checks and writes for an event in PostgreSQL.
 * Every query in the critical section must use the supplied transaction client.
 * A failed acquisition/transaction fails closed; lock contention or transaction
 * abort cannot permit an unlocked capacity write.
 *
 * It is also the event's questionnaire lock (#982). Every question edit (add,
 * update, delete) and every answer write (guest RSVPs, host RSVP edits and the
 * standalone questionnaire) holds it, and answer writes re-read the questions
 * inside it, so an answer is always checked against the definition it commits
 * under.
 */
export async function withEventCapacityLock<T>(
  eventId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`rsvp-cap:${eventId}`}, 0))`;
      return fn(tx);
    },
    { maxWait: 10000, timeout: 15000 }
  );
}
