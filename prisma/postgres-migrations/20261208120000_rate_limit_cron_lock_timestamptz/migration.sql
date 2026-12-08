-- Convert RateLimit and CronLock timestamps to TIMESTAMPTZ(3) so non-UTC
-- PostgreSQL session TimeZone settings cannot corrupt rate-limit windows
-- or cron lease comparisons. Truncate ephemeral UNLOGGED RateLimit rows and
-- cap existing CronLock rows at one 600s lease so non-UTC pre-upgrade rows
-- cannot block callers or cron jobs for hours.
BEGIN;

TRUNCATE TABLE "RateLimit";

ALTER TABLE "RateLimit"
  ALTER COLUMN "expireAt" TYPE TIMESTAMPTZ(3);

ALTER TABLE "CronLock"
  ALTER COLUMN "lockedAt" TYPE TIMESTAMPTZ(3)
    USING LEAST("lockedAt" AT TIME ZONE 'UTC', CURRENT_TIMESTAMP),
  ALTER COLUMN "expireAt" TYPE TIMESTAMPTZ(3)
    USING LEAST("expireAt" AT TIME ZONE 'UTC', CURRENT_TIMESTAMP + INTERVAL '600 seconds');

COMMIT;
