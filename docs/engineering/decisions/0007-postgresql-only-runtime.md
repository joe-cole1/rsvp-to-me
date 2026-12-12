# ADR 0007: PostgreSQL-Only Runtime (Redis Removal)

- **Status:** Accepted
- **Date:** 2026-12-06
- **Related:** #989, #991, [ADR 0003](0003-unified-notifications.md), [ADR 0004](0004-account-proof-and-participation.md)

## Context

Through `v2.2.1`, RSVP to Me ran a 3-container Compose stack (`app`, `postgres`, `redis`) where Redis served three auxiliary roles:

1. **Best-effort session mirror (`session:<id>`):** Every `getSession()` call still queried PostgreSQL `Session` and `User` as the sole authority for revocation and roles (ADR 0004); nothing read `session:*` from Redis.
2. **Fixed-window rate limiting (`lib/rateLimit.ts`):** Redis accelerated counters with a PostgreSQL `INSERT ... ON CONFLICT DO UPDATE` fallback already present.
3. **Cron locking and email delivery diagnostics (`lib/cron-scheduler.ts`, `lib/reminders.ts`, `lib/email-diagnostics.ts`):** Redis held short-lived job locks (with a PostgreSQL `CronLock` fallback) and a 24-hour / 200-entry capped list of recent email provider outcomes.

Maintaining Redis added a stateful container, `REDIS_PASSWORD` / `REDIS_URL` configuration, dual code paths, and CI/smoke infrastructure for an application whose traffic profile fits comfortably on PostgreSQL 18 alone.

## Decision

Remove Redis (`lib/redis.ts`, the `redis` npm package, the `redis` Compose service, and all `REDIS_*` configuration) and standardize on a 2-container PostgreSQL-only runtime (`app` + `postgres`):

1. **Sessions:** PostgreSQL `Session` and `User` remain the sole session, role, and revocation authority (ADR 0004). Dead `session:*` cache writes/deletes are removed.
2. **Unlogged `RateLimit` table:** `lib/rateLimit.ts` uses only the single-statement atomic PostgreSQL `INSERT INTO "RateLimit" ... ON CONFLICT ("key") DO UPDATE ... RETURNING "points", ("expireAt" AT TIME ZONE 'UTC') AS "expireAt"`, and `cleanupRateLimits()` deletes rows in SQL via `WHERE "expireAt" <= CURRENT_TIMESTAMP`. Migration `20261206210000_postgresql_only_runtime` converts `"RateLimit"` to `UNLOGGED` (`ALTER TABLE "RateLimit" SET UNLOGGED;`) to avoid WAL overhead on hot rate-limit counters, and migration `20261208120000_rate_limit_cron_lock_timestamptz` converts `"RateLimit"."expireAt"` and `"CronLock".{"lockedAt","expireAt"}` to `TIMESTAMPTZ(3)` (truncating ephemeral `"RateLimit"` rows and capping existing `"CronLock"` expiries at 600 seconds) so non-UTC PostgreSQL session `TimeZone` settings remain invariant. Because `@prisma/adapter-pg` overwrites `TIMESTAMPTZ` offsets with `+00:00`, raw queries returning `Date` fields (`lib/rateLimit.ts`, `lib/delivery-diagnostics.ts`) project timestamps in SQL using `AT TIME ZONE 'UTC'`.
   - **Crash behavior:** PostgreSQL automatically truncates `UNLOGGED` tables after an unclean shutdown, which resets active fixed-window counters. This tradeoff is accepted for rate limiting. Clean shutdowns and `pg_dump` / `psql` restores preserve both the `UNLOGGED` DDL and rows.
   - **Regression guard:** Because Prisma's schema engine does not inspect `pg_class.relpersistence`, an integration regression test asserts `relpersistence = 'u'` after `prisma migrate deploy` so a future table-recreating migration cannot silently revert it to logged.
3. **Owner-scoped `CronLock` (`lib/cron-lock.ts`):** `CronLock` adds a nullable `owner TEXT` column. Acquisition uses a single atomic `INSERT ... ON CONFLICT ("jobName") DO UPDATE ... WHERE "CronLock"."expireAt" <= CURRENT_TIMESTAMP RETURNING "jobName"` evaluated strictly against `CURRENT_TIMESTAMP` (database clock). Release runs `DELETE FROM "CronLock" WHERE "jobName" = $1 AND "owner" = $2` so a slow worker whose lease expired can never delete a successor's lock.
   - **Lease semantics:** Leases do not auto-renew. Every job's configured lease (`600` seconds today) must exceed its worst-case runtime, including `pg_dump` in `run_backup` (bounded by `BACKUP_TIMEOUT_MS = 540_000` with `killSignal: "SIGKILL"` in `lib/backup.ts`).
4. **PostgreSQL `DeliveryDiagnostic` (`lib/delivery-diagnostics.ts`):** Replaces the Redis list with the `"DeliveryDiagnostic"` table (`id`, `at TIMESTAMPTZ(3)`, `elapsedMs`, `channel`, `provider`, `category`, `outcome`, `reason`, indexed on `at DESC`).
   - **No PII:** Every text column is validated against closed Zod allowlists (`channel` starts at `["email"]` and widens in #994).
   - **Fire-and-forget isolation:** Writes are never awaited by delivery paths and execute in a short transaction with `SET LOCAL statement_timeout = '750ms'` and `SET LOCAL lock_timeout = '250ms'` (`maxWait: 250`, `timeout: 1000`), swallowing any error so a slow or locked database releases its pooled connection quickly without delaying or altering delivery outcomes.
   - **Bounded history & pruning:** Reads return `at > CURRENT_TIMESTAMP - INTERVAL '24 hours'` ordered `at DESC` capped at `200` rows, surviving app restarts. A `prune_delivery_diagnostics` cron job runs on startup and hourly under its own `CronLock` to delete rows older than 24 hours or beyond the newest 200.

## Authentication counter privacy (#986, #999)

The PostgreSQL limiter receives only keyed digests of normalized sign-in contacts,
registration emails and configured client IPs for authentication actions.
`lib/auth-rate-key.ts` applies HMAC-SHA-256 to a versioned tuple containing
the identity kind, purpose and value, using the configuration secret helper.
The separate domains prevent matching equal inputs across purposes. Setup and
host registration intentionally share a domain. A database-only reader cannot
check guesses with a public hash, which matters especially for phone numbers.

Missing key material fails closed. All replicas must use the same effective
secret. Rotation or adoption of the new format gives those counters a fresh
window. This is an accepted tradeoff for ephemeral quotas. Existing rows
expire through normal cleanup, with no plaintext lookup or backfill. LOGIN
challenge attempts, session records, other limiters and the atomic SQL window
algorithm are independent of this change.

## Upgrade Notes

- Existing `v2.2.x` operators upgrade with `docker compose -f docker-compose.release.yml up -d --remove-orphans` (or `docker compose up -d --remove-orphans`) so Compose stops and removes the retired `redis` container.
- Leftover `REDIS_URL` and `REDIS_PASSWORD` values in `.env` are ignored safely with no startup failure or Redis connection attempt.
- Operators may delete `./redis_data/` after verifying the `v3.0.0` upgrade; `redis_data/` remains in `.gitignore`, `.dockerignore`, and `.prettierignore` during the transition.
