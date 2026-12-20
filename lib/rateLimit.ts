import { db } from "./db";
import { logSafe } from "./logger";

export async function rateLimit(
  key: string,
  limit: number,
  windowSeconds: number
): Promise<{ success: boolean; limit: number; remaining: number; reset: Date }> {
  // One statement serializes creation, expired-window reset and increments on
  // the unique key. A read followed by an upsert/update can admit concurrent
  // callers beyond the limit or reset another caller's fresh window.
  // @prisma/adapter-pg rewrites TIMESTAMPTZ offsets to +00:00, so project to
  // UTC in SQL (`AT TIME ZONE 'UTC'`) so `reset` parses accurately in any TimeZone.
  const [record] = await db.$queryRaw<{ points: number; expireAt: Date }[]>`
    INSERT INTO "RateLimit" ("key", "points", "expireAt")
    VALUES (${key}, 1, CURRENT_TIMESTAMP + ${windowSeconds} * INTERVAL '1 second')
    ON CONFLICT ("key") DO UPDATE SET
      "points" = CASE
        WHEN "RateLimit"."expireAt" <= CURRENT_TIMESTAMP THEN 1
        ELSE "RateLimit"."points" + 1
      END,
      "expireAt" = CASE
        WHEN "RateLimit"."expireAt" <= CURRENT_TIMESTAMP THEN EXCLUDED."expireAt"
        ELSE "RateLimit"."expireAt"
      END
    RETURNING "points", ("expireAt" AT TIME ZONE 'UTC') AS "expireAt"
  `;

  return {
    success: record.points <= limit,
    limit,
    remaining: Math.max(0, limit - record.points),
    reset: record.expireAt,
  };
}

/**
 * Atomically check an existing caller bucket and charge the shared anonymous
 * bucket in one serialized transaction (#1030).
 *
 * Acquiring a transaction advisory lock on `primary.key` prevents concurrent
 * requests from the same caller from passing a read-only check simultaneously
 * and draining `shared.key` before rejecting. If `primary` is already at limit
 * or `shared` is exhausted, no new `primary` row is inserted so forged keys
 * cannot bloat `RateLimit`.
 */
const PRIMARY_LIMIT_ROLLBACK = Symbol("PRIMARY_LIMIT_ROLLBACK");

export async function rateLimitPrimaryAndShared(
  primary: { key: string; limit: number; windowSeconds: number },
  shared: { key: string; limit: number; windowSeconds: number }
): Promise<{ success: boolean }> {
  try {
    return await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${primary.key}, 0))`;
      const existing = await tx.$queryRaw<{ points: number }[]>`
        SELECT "points"
        FROM "RateLimit"
        WHERE "key" = ${primary.key} AND "expireAt" > CURRENT_TIMESTAMP
        LIMIT 1
      `;
      if ((existing[0]?.points ?? 0) >= primary.limit) {
        return { success: false };
      }
      const [sharedRecord] = await tx.$queryRaw<{ points: number }[]>`
        INSERT INTO "RateLimit" ("key", "points", "expireAt")
        VALUES (${shared.key}, 1, CURRENT_TIMESTAMP + ${shared.windowSeconds} * INTERVAL '1 second')
        ON CONFLICT ("key") DO UPDATE SET
          "points" = CASE
            WHEN "RateLimit"."expireAt" <= CURRENT_TIMESTAMP THEN 1
            ELSE "RateLimit"."points" + 1
          END,
          "expireAt" = CASE
            WHEN "RateLimit"."expireAt" <= CURRENT_TIMESTAMP THEN EXCLUDED."expireAt"
            ELSE "RateLimit"."expireAt"
          END
        RETURNING "points"
      `;
      if (sharedRecord.points > shared.limit) {
        return { success: false };
      }
      const [primaryRecord] = await tx.$queryRaw<{ points: number }[]>`
        INSERT INTO "RateLimit" ("key", "points", "expireAt")
        VALUES (${primary.key}, 1, CURRENT_TIMESTAMP + ${primary.windowSeconds} * INTERVAL '1 second')
        ON CONFLICT ("key") DO UPDATE SET
          "points" = CASE
            WHEN "RateLimit"."expireAt" <= CURRENT_TIMESTAMP THEN 1
            ELSE "RateLimit"."points" + 1
          END,
          "expireAt" = CASE
            WHEN "RateLimit"."expireAt" <= CURRENT_TIMESTAMP THEN EXCLUDED."expireAt"
            ELSE "RateLimit"."expireAt"
          END
        RETURNING "points"
      `;
      if (primaryRecord.points > primary.limit) {
        // Roll back the shared charge (and over-limit increment) if final primary
        // admission fails due to any out-of-band writer (#1030).
        throw PRIMARY_LIMIT_ROLLBACK;
      }
      return { success: true };
    });
  } catch (error) {
    if (error === PRIMARY_LIMIT_ROLLBACK) return { success: false };
    throw error;
  }
}

export async function cleanupRateLimits(): Promise<void> {
  await db.$executeRaw`
    DELETE FROM "RateLimit"
    WHERE "expireAt" <= CURRENT_TIMESTAMP
  `.catch(logSafe("cleanupRateLimits"));
}
