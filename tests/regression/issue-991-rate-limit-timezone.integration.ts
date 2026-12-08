// #991 root cause: RateLimit.expireAt and CronLock.{lockedAt,expireAt} were
// defined as TIMESTAMP(3) without time zone while rateLimit() and
// acquireCronLock() wrote CURRENT_TIMESTAMP (session-local wall clock) and
// cleanupRateLimits() compared against JavaScript Date (sent as UTC). Any
// non-UTC PostgreSQL session TimeZone caused cleanupRateLimits() to wipe
// active windows west of UTC and inflated Retry-After hours into the future
// east of UTC. Migrating those columns to TIMESTAMPTZ(3) and comparing
// CURRENT_TIMESTAMP in SQL keeps rate limits and cron leases zone-invariant.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";
import { db as defaultDb } from "@/lib/db";

const prefix = `tz-test:${randomUUID()}:`;

type ScopedRuntime = {
  db: typeof defaultDb;
  rateLimit: typeof import("@/lib/rateLimit").rateLimit;
  cleanupRateLimits: typeof import("@/lib/rateLimit").cleanupRateLimits;
  acquireCronLock: typeof import("@/lib/cron-lock").acquireCronLock;
  releaseCronLock: typeof import("@/lib/cron-lock").releaseCronLock;
  recentDeliveryDiagnostics: typeof import("@/lib/delivery-diagnostics").recentDeliveryDiagnostics;
};

async function withSessionTimeZone<T>(
  timeZone: string,
  fn: (runtime: ScopedRuntime) => Promise<T>
): Promise<T> {
  const originalUrl = process.env.DATABASE_URL;
  if (!originalUrl) {
    throw new Error("DATABASE_URL is required for timezone integration test");
  }
  const globalForPrisma = globalThis as unknown as { prisma?: typeof defaultDb };
  const originalPrisma = globalForPrisma.prisma;

  const url = new URL(originalUrl);
  url.searchParams.set("options", `-c TimeZone=${timeZone}`);

  let scopedDb: typeof defaultDb | undefined;
  try {
    process.env.DATABASE_URL = url.toString();
    globalForPrisma.prisma = undefined;
    vi.resetModules();

    const [
      { db },
      { rateLimit, cleanupRateLimits },
      { acquireCronLock, releaseCronLock },
      { recentDeliveryDiagnostics },
    ] = await Promise.all([
      import("@/lib/db"),
      import("@/lib/rateLimit"),
      import("@/lib/cron-lock"),
      import("@/lib/delivery-diagnostics"),
    ]);
    scopedDb = db;

    const tzRows = await db.$queryRaw<{ TimeZone: string }[]>`SHOW TIMEZONE`;
    expect(tzRows[0]?.TimeZone).toBe(timeZone);

    return await fn({
      db,
      rateLimit,
      cleanupRateLimits,
      acquireCronLock,
      releaseCronLock,
      recentDeliveryDiagnostics,
    });
  } finally {
    if (scopedDb) {
      await scopedDb.$disconnect().catch(() => {});
    }
    process.env.DATABASE_URL = originalUrl;
    globalForPrisma.prisma = originalPrisma;
    vi.resetModules();
  }
}

afterAll(async () => {
  await defaultDb.rateLimit.deleteMany({ where: { key: { startsWith: prefix } } });
  await defaultDb.cronLock.deleteMany({ where: { jobName: { startsWith: prefix } } });
});

describe("#991 non-UTC PostgreSQL session TimeZone invariance", () => {
  it.each(["America/New_York", "Asia/Seoul"])(
    "preserves RateLimit windows across cleanupRateLimits() and reports accurate reset under %s",
    async (timeZone) => {
      const bucket = `${prefix}rate:${timeZone}:${randomUUID()}`;

      await withSessionTimeZone(timeZone, async ({ rateLimit, cleanupRateLimits }) => {
        for (let i = 0; i < 3; i++) {
          const allowed = await rateLimit(bucket, 3, 600);
          expect(allowed.success).toBe(true);
        }

        const blocked = await rateLimit(bucket, 3, 600);
        expect(blocked.success).toBe(false);
        const retryAfterSeconds = Math.ceil((blocked.reset.getTime() - Date.now()) / 1000);
        expect(retryAfterSeconds).toBeGreaterThanOrEqual(550);
        expect(retryAfterSeconds).toBeLessThanOrEqual(605);

        await cleanupRateLimits();

        const afterCleanup = await rateLimit(bucket, 3, 600);
        expect(afterCleanup.success).toBe(false);
      });
    }
  );

  it("enforces CronLock exclusion across different non-UTC session TimeZones", async () => {
    const jobName = `${prefix}cron:${randomUUID()}`;
    let owner: string | null = null;

    try {
      owner = await withSessionTimeZone("America/New_York", ({ acquireCronLock }) =>
        acquireCronLock(jobName, 600)
      );
      expect(owner).toEqual(expect.any(String));

      const competing = await withSessionTimeZone("Asia/Seoul", ({ acquireCronLock }) =>
        acquireCronLock(jobName, 600)
      );
      expect(competing).toBeNull();
    } finally {
      if (owner) {
        await withSessionTimeZone("America/New_York", ({ releaseCronLock }) =>
          releaseCronLock(jobName, owner!)
        );
      }
    }
  });

  it.each(["America/New_York", "Asia/Seoul"])(
    "returns accurate UTC DeliveryDiagnostic.at timestamps under %s",
    async (timeZone) => {
      const diagId = randomUUID();
      const insertedAtMs = Date.now();
      try {
        await withSessionTimeZone(timeZone, async ({ db, recentDeliveryDiagnostics }) => {
          await db.$executeRaw`
            INSERT INTO "DeliveryDiagnostic" ("id", "at", "elapsedMs", "channel", "provider", "category", "outcome", "reason")
            VALUES (${diagId}, CURRENT_TIMESTAMP, 12, 'email', 'smtp', 'event', 'accepted', NULL)
          `;
          const history = await recentDeliveryDiagnostics("email");
          expect(history.available).toBe(true);
          if (!history.available) throw new Error("Expected diagnostics to be available");
          const entry = history.entries.find((item) => item.id === diagId);
          expect(entry).toBeDefined();
          expect(Math.abs(entry!.at - insertedAtMs)).toBeLessThan(60_000);
        });
      } finally {
        await defaultDb.deliveryDiagnostic.deleteMany({ where: { id: diagId } });
      }
    }
  );

  it("upgrades populated non-UTC TIMESTAMP(3) tables cleanly with the real migration SQL", async () => {
    const schema = `tz_mig_${randomUUID().replaceAll("-", "")}`;
    const migrationSql = readFileSync(
      resolve(
        "prisma/postgres-migrations/20261208120000_rate_limit_cron_lock_timestamptz/migration.sql"
      ),
      "utf8"
    );
    const client = new Client({ connectionString: process.env.DATABASE_URL });
    await client.connect();

    try {
      await client.query(`CREATE SCHEMA "${schema}"`);
      await client.query(`SET search_path TO "${schema}"`);
      await client.query(`SET TIME ZONE 'Asia/Seoul'`);
      await client.query(`
        CREATE UNLOGGED TABLE "RateLimit" (
          "key" TEXT PRIMARY KEY,
          "points" INTEGER NOT NULL,
          "expireAt" TIMESTAMP(3) NOT NULL
        );
        CREATE TABLE "CronLock" (
          "jobName" TEXT PRIMARY KEY,
          "lockedAt" TIMESTAMP(3) NOT NULL,
          "expireAt" TIMESTAMP(3) NOT NULL,
          "owner" TEXT
        );
      `);
      // Insert pre-upgrade rows the way v2.2.1 wrote them under Asia/Seoul (+09:00 wall clock).
      await client.query(`
        INSERT INTO "RateLimit" ("key", "points", "expireAt")
        VALUES ('old-bucket', 99, CURRENT_TIMESTAMP - INTERVAL '1 minute');
        INSERT INTO "CronLock" ("jobName", "lockedAt", "expireAt", "owner")
        VALUES ('run_backup', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP + INTERVAL '600 seconds', 'old-owner');
      `);

      await client.query(migrationSql);

      const rateRows = await client.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM "RateLimit"`
      );
      expect(rateRows.rows[0]?.count).toBe("0");

      const relRows = await client.query<{ relpersistence: string }>(
        `SELECT relpersistence::text AS relpersistence FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = 'RateLimit'`,
        [schema]
      );
      expect(relRows.rows[0]?.relpersistence).toBe("u");

      const colRows = await client.query<{
        table_name: string;
        column_name: string;
        data_type: string;
      }>(
        `SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = $1 AND ((table_name = 'RateLimit' AND column_name = 'expireAt') OR (table_name = 'CronLock' AND column_name IN ('lockedAt', 'expireAt')))`,
        [schema]
      );
      expect(colRows.rows).toHaveLength(3);
      for (const col of colRows.rows) {
        expect(col.data_type).toBe("timestamp with time zone");
      }

      const lockRows = await client.query<{ remaining_seconds: number }>(
        `SELECT EXTRACT(EPOCH FROM ("expireAt" - CURRENT_TIMESTAMP))::double precision AS remaining_seconds FROM "CronLock" WHERE "jobName" = 'run_backup'`
      );
      expect(lockRows.rows[0]?.remaining_seconds).toBeLessThanOrEqual(601);
      expect(lockRows.rows[0]?.remaining_seconds).toBeGreaterThan(580);
    } finally {
      await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => {});
      await client.end().catch(() => {});
    }
  });
});
