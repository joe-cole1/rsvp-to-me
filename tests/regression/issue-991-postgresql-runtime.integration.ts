// #991 regression: removing Redis leaves RateLimit and DeliveryDiagnostic
// backed solely by PostgreSQL. Verify against real PostgreSQL that:
// 1. RateLimit is UNLOGGED (relpersistence = 'u') so high-write counters avoid WAL.
// 2. DeliveryDiagnostic persists entries, enforces the 24h & 200-row read cap,
//    and prunes expired (>24h) and overflow (>200) rows cleanly.
// 3. Fire-and-forget writes time out via lock_timeout under ACCESS EXCLUSIVE
//    contention without blocking or failing the delivery caller.
// 4. A real pg_dump -> psql restore preserves both RateLimit's UNLOGGED table
//    attribute and persisted DeliveryDiagnostic rows.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { Client } from "pg";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import {
  pruneDeliveryDiagnostics,
  recentEmailDiagnostics,
  startEmailDiagnostic,
} from "@/lib/delivery-diagnostics";

beforeEach(async () => {
  await db.deliveryDiagnostic.deleteMany();
});

afterAll(async () => {
  await db.deliveryDiagnostic.deleteMany();
});

function runDocker(args: string[]): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn("docker", args, { stdio: ["ignore", "pipe", "pipe"] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolvePromise(Buffer.concat(stdout).toString("utf8"));
      } else {
        reject(
          new Error(
            `docker ${args.slice(0, 6).join(" ")} exited ${code}: ${Buffer.concat(stderr).toString("utf8")}`
          )
        );
      }
    });
  });
}

describe("#991 PostgreSQL-only runtime stores", () => {
  it("stores RateLimit as an UNLOGGED table in PostgreSQL", async () => {
    const rows = await db.$queryRaw<{ relpersistence: string }[]>`
      SELECT relpersistence::text AS relpersistence
      FROM pg_class
      WHERE relname = 'RateLimit'
    `;
    expect(rows).toEqual([{ relpersistence: "u" }]);
  });

  it("persists delivery diagnostics, enforces the 24h and 200-row caps, and prunes stale/overflow rows", async () => {
    const finish = startEmailDiagnostic("admin_test", "smtp");
    finish([{ status: "accepted" }]);

    await vi.waitFor(async () => {
      expect(await recentEmailDiagnostics()).toEqual({
        available: true,
        entries: [
          expect.objectContaining({
            category: "admin_test",
            provider: "smtp",
            outcome: "accepted",
          }),
        ],
      });
    });

    await db.deliveryDiagnostic.deleteMany();

    const now = Date.now();
    const freshRows = Array.from({ length: 205 }, (_, index) => ({
      id: randomUUID(),
      at: new Date(now - index * 1000),
      elapsedMs: 10 + index,
      channel: "email",
      provider: "smtp",
      category: "event",
      outcome: "accepted",
      reason: null,
    }));
    const staleIds = Array.from({ length: 3 }, () => randomUUID());
    const staleRows = staleIds.map((id, index) => ({
      id,
      at: new Date(now - (25 + index) * 3600 * 1000),
      elapsedMs: 15,
      channel: "email",
      provider: "smtp",
      category: "event",
      outcome: "failed",
      reason: "rejected",
    }));

    await db.deliveryDiagnostic.createMany({ data: [...freshRows, ...staleRows] });

    const history = await recentEmailDiagnostics();
    expect(history.available).toBe(true);
    if (!history.available) throw new Error("Expected diagnostic history to be available");
    expect(history.entries).toHaveLength(200);
    for (const staleId of staleIds) {
      expect(history.entries.some((entry) => entry.id === staleId)).toBe(false);
    }

    const deleted = await pruneDeliveryDiagnostics();
    expect(deleted).toBeGreaterThanOrEqual(8);
    expect(await db.deliveryDiagnostic.count()).toBe(200);

    const remainingStale = await db.deliveryDiagnostic.count({
      where: { at: { lte: new Date(now - 24 * 3600 * 1000) } },
    });
    expect(remainingStale).toBe(0);
  });

  it("drops fire-and-forget diagnostic writes via lock_timeout without blocking the caller under ACCESS EXCLUSIVE lock", async () => {
    const blocker = new Client({ connectionString: process.env.DATABASE_URL });
    await blocker.connect();

    try {
      await blocker.query("BEGIN");
      await blocker.query('LOCK TABLE "DeliveryDiagnostic" IN ACCESS EXCLUSIVE MODE');

      const started = performance.now();
      const finish = startEmailDiagnostic("event", "smtp");
      expect(() => finish([{ status: "accepted" }])).not.toThrow();
      expect(performance.now() - started).toBeLessThan(100);

      // Wait past the 250ms lock_timeout while the exclusive lock is still held
      // so the background diagnostic transaction fails cleanly and rolls back.
      await new Promise((done) => setTimeout(done, 450));
      await blocker.query("ROLLBACK");
    } finally {
      await blocker.end().catch(() => {});
    }

    expect(await db.deliveryDiagnostic.count()).toBe(0);

    const subsequent = startEmailDiagnostic("event", "smtp");
    subsequent([{ status: "accepted" }]);
    await vi.waitFor(async () => {
      expect(await db.deliveryDiagnostic.count()).toBe(1);
    });
  });

  it("preserves RateLimit UNLOGGED status and DeliveryDiagnostic rows across pg_dump and psql restore", async () => {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) throw new Error("DATABASE_URL is required");
    const parsedUrl = new URL(databaseUrl);
    const host = parsedUrl.hostname === "localhost" ? "127.0.0.1" : parsedUrl.hostname;
    const port = parsedUrl.port || "5432";
    const user = decodeURIComponent(parsedUrl.username || "postgres");
    const password = decodeURIComponent(parsedUrl.password || "");
    const sourceDb = parsedUrl.pathname.replace(/^\//, "");

    const postgresImage = execFileSync(
      process.execPath,
      [resolve("scripts/compose-service-image.cjs"), "postgres"],
      { encoding: "utf8" }
    ).trim();

    const rowId = randomUUID();
    await db.deliveryDiagnostic.create({
      data: {
        id: rowId,
        at: new Date(),
        elapsedMs: 42,
        channel: "email",
        provider: "smtp",
        category: "account",
        outcome: "accepted",
        reason: null,
      },
    });

    const script = [
      'PGPASSWORD="$SRC_PASS" pg_dump --no-owner --no-privileges -h "$SRC_HOST" -p "$SRC_PORT" -U "$SRC_USER" -d "$SRC_DB" > /tmp/dump.sql',
      "initdb --no-locale --encoding=UTF8 -D /tmp/pgdata --auth=trust --no-sync >/dev/null",
      `pg_ctl -D /tmp/pgdata -o "-c fsync=off -c synchronous_commit=off -c listen_addresses='' -k /tmp" -l /tmp/pg.log start >/dev/null`,
      "trap 'pg_ctl -D /tmp/pgdata -m immediate stop >/dev/null 2>&1 || true' EXIT",
      "psql -h /tmp -U postgres -d postgres -v ON_ERROR_STOP=1 -f /tmp/dump.sql >/dev/null",
      `psql -h /tmp -U postgres -d postgres -At -c "SELECT relpersistence FROM pg_class WHERE relname = 'RateLimit';"`,
      `psql -h /tmp -U postgres -d postgres -At -v row_id="$ROW_ID" <<'SQL'`,
      `SELECT id || '|' || channel || '|' || provider || '|' || category || '|' || outcome FROM "DeliveryDiagnostic" WHERE id = :'row_id';`,
      "SQL",
    ].join("\n");

    const stdout = await runDocker([
      "run",
      "--rm",
      "--network",
      "host",
      "--user",
      "postgres",
      "-e",
      `SRC_HOST=${host}`,
      "-e",
      `SRC_PORT=${port}`,
      "-e",
      `SRC_USER=${user}`,
      "-e",
      `SRC_PASS=${password}`,
      "-e",
      `SRC_DB=${sourceDb}`,
      "-e",
      `ROW_ID=${rowId}`,
      postgresImage,
      "sh",
      "-eu",
      "-c",
      script,
    ]);

    const lines = stdout
      .trim()
      .split(/\r?\n/)
      .filter((line) => line.length > 0);
    expect(lines).toEqual(["u", `${rowId}|email|smtp|account|accepted`]);
  });
});
