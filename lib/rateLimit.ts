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

export async function cleanupRateLimits(): Promise<void> {
  await db.$executeRaw`
    DELETE FROM "RateLimit"
    WHERE "expireAt" <= CURRENT_TIMESTAMP
  `.catch(logSafe("cleanupRateLimits"));
}
