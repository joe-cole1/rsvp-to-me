import "server-only";
import { randomUUID } from "node:crypto";
import { db } from "./db";
import { logSafe } from "./logger";

// Leases do not renew while a job runs. Every caller's lockDurationSeconds
// (600s today) must exceed its worst-case runtime, including pg_dump in run_backup.

/**
 * Acquires a non-renewing PostgreSQL lease for `jobName` using the database
 * clock. Returns an ownership token on success, or null if another instance
 * currently holds an unexpired lease.
 */
export async function acquireCronLock(
  jobName: string,
  lockDurationSeconds: number
): Promise<string | null> {
  const owner = randomUUID();
  const rows = await db.$queryRaw<{ jobName: string }[]>`
    INSERT INTO "CronLock" ("jobName", "lockedAt", "expireAt", "owner")
    VALUES (${jobName}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + ${lockDurationSeconds} * INTERVAL '1 second', ${owner})
    ON CONFLICT ("jobName") DO UPDATE
      SET "lockedAt" = EXCLUDED."lockedAt",
          "expireAt" = EXCLUDED."expireAt",
          "owner" = EXCLUDED."owner"
      WHERE "CronLock"."expireAt" <= CURRENT_TIMESTAMP
    RETURNING "jobName"
  `;
  return rows.length > 0 ? owner : null;
}

/**
 * Releases `jobName` only if this instance still owns the active row. A stale
 * instance whose lease expired never deletes a successor's lock.
 */
export async function releaseCronLock(jobName: string, owner: string): Promise<boolean> {
  const deleted = await db.$executeRaw`
    DELETE FROM "CronLock"
    WHERE "jobName" = ${jobName} AND "owner" = ${owner}
  `;
  return deleted > 0;
}

/**
 * Runs `fn` under an atomic PostgreSQL cron lock and releases the lock only for
 * the acquiring owner token. Returns false when skipped due to contention.
 */
export async function runWithCronLock(
  jobName: string,
  lockDurationSeconds: number,
  fn: () => Promise<void>,
  logContext = "cron"
): Promise<boolean> {
  const owner = await acquireCronLock(jobName, lockDurationSeconds);
  if (!owner) {
    console.log(
      `[${logContext}] Failed to acquire database lock for job "${jobName}" (another instance is running). Skipping.`
    );
    return false;
  }

  try {
    await fn();
  } finally {
    await releaseCronLock(jobName, owner).catch(
      logSafe(`${logContext}:release-db-lock:${jobName}`)
    );
  }
  return true;
}
