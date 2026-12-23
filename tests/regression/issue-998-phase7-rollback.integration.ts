// Root cause (#998): v3 upgrade drops legacy tables and columns only after in-transaction
// SQL invariant assertions succeed. If any invariant fails, the entire atomic
// migration must roll back atomically (leaving Event.hostAlertsEnabled absent and all
// legacy tables/columns intact), record a failed migration row, trigger check-v3-readiness
// Outcome 2, and cause migrate-db.js to exit on P3009 without retrying.
//
// v3.0.0 QC: PostgreSQL can finish the upgrade after the app that sent it was killed.
// Prisma then never records it, and the readiness check told people to mark the finished
// upgrade as rolled back. The next start refused the database as an intermediate build.
// Root cause: the advice looked only at the history row, never at the schema.

import { createRequire } from "node:module";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import readiness from "@/scripts/check-v3-readiness.cjs";

const { checkV3Readiness, V3_UNFINISHED } = readiness;
const baseUrl =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:5432/rsvp_test";
const FLOOR_MIGRATION = "20261206120000_rsvp_linked_vote_claim_foreign_keys";
const UPGRADE_MIGRATION = "20261206120001_v3_0_0_upgrade";

function withSchema(urlStr: string, schemaName: string): string {
  const u = new URL(urlStr);
  u.searchParams.set("schema", schemaName);
  u.searchParams.set("options", `-c search_path=${schemaName}`);
  return u.toString();
}

function copyMigrationsUpTo(stopAt: string): string {
  const srcRoot = path.join(process.cwd(), "prisma", "postgres-migrations");
  const dstRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rsvp-p7-pre-"));
  const dirs = fs
    .readdirSync(srcRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  for (const name of dirs) {
    fs.cpSync(path.join(srcRoot, name), path.join(dstRoot, name), { recursive: true });
    if (name === stopAt) break;
  }
  return dstRoot;
}

const tempSchemas: string[] = [];
const tempDirs: string[] = [];

afterAll(async () => {
  const admin = new Client({ connectionString: baseUrl });
  await admin.connect();
  try {
    for (const name of tempSchemas) {
      await admin.query(`DROP SCHEMA IF EXISTS "${name}" CASCADE`);
    }
  } finally {
    await admin.end();
  }
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function createFloorSchema(prefix: string) {
  const schemaName = `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  tempSchemas.push(schemaName);
  const admin = new Client({ connectionString: baseUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE SCHEMA "${schemaName}"`);
  } finally {
    await admin.end();
  }

  const dbUrl = withSchema(baseUrl, schemaName);
  const preMigrationsDir = copyMigrationsUpTo(FLOOR_MIGRATION);
  tempDirs.push(preMigrationsDir);

  const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), "rsvp-p7-cfg-"));
  tempDirs.push(cfgDir);
  fs.writeFileSync(
    path.join(cfgDir, "schema.prisma"),
    `datasource db {\n  provider = "postgresql"\n}\n`
  );
  fs.writeFileSync(
    path.join(cfgDir, "pre.config.mjs"),
    `export default {\n  schema: "schema.prisma",\n  migrations: { path: ${JSON.stringify(preMigrationsDir)} },\n  datasource: { url: ${JSON.stringify(dbUrl)} },\n};\n`
  );

  const prismaBin = path.join(process.cwd(), "node_modules", ".bin", "prisma");
  execFileSync(prismaBin, ["migrate", "deploy", "--config", path.join(cfgDir, "pre.config.mjs")], {
    stdio: "pipe",
    env: { ...process.env, DATABASE_URL: dbUrl },
  });
  return { schemaName, dbUrl, prismaBin };
}

const resolve = (how: "applied" | "rolled-back") =>
  `prisma migrate resolve --${how} ${UPGRADE_MIGRATION}`;

/** Readiness and everything it printed, once Prisma's connection has let go of its lock. */
async function settledReadiness(databaseUrl: string) {
  for (let attempt = 1; ; attempt++) {
    const lines: string[] = [];
    const add = (line: string) => lines.push(line);
    const result = await checkV3Readiness({
      databaseUrl,
      env: { ...process.env, EMAIL_PROVIDER: "smtp", SMTP_HOST: "smtp.example.org" },
      logger: { log: add, warn: add, error: add },
    });
    if (result.reason !== "migration_running" || attempt === 50)
      return { result, text: lines.join("\n") };
    await new Promise((done) => setTimeout(done, 100));
  }
}

function prisma(prismaBin: string, dbUrl: string, ...args: string[]) {
  const { status, stdout, stderr } = spawnSync(prismaBin, ["migrate", ...args], {
    encoding: "utf8",
    env: { ...process.env, DATABASE_URL: dbUrl },
  });
  return { status, output: stdout + stderr };
}

describe("interrupted v3 upgrade that PostgreSQL finished", () => {
  it.each([
    ["is unfinished in the history", false],
    ["was already marked as rolled back", true],
  ])(
    "recovers with --applied when it %s",
    async (_, markedRolledBack) => {
      const { dbUrl, prismaBin } = await createFloorSchema("interrupted");
      const client = new Client({ connectionString: dbUrl });
      await client.connect();
      try {
        await client.query(
          `INSERT INTO "User" (id, email, role) VALUES ('kept', 'kept@example.test', 'ADMIN')`
        );
        expect(prisma(prismaBin, dbUrl, "deploy")).toMatchObject({ status: 0 });
        // What an app killed during the statement leaves: the schema, but no recorded end.
        await client.query(
          "UPDATE _prisma_migrations SET finished_at = NULL, applied_steps_count = 0 WHERE migration_name = $1",
          [UPGRADE_MIGRATION]
        );
        expect(prisma(prismaBin, dbUrl, "deploy").output).toContain("P3009");
        if (markedRolledBack)
          expect(
            prisma(prismaBin, dbUrl, "resolve", "--rolled-back", UPGRADE_MIGRATION)
          ).toMatchObject({ status: 0 });

        const blocked = await settledReadiness(dbUrl);
        expect(blocked.result).toMatchObject({ ok: false, outcome: 2, v3Schema: "complete" });
        expect(blocked.text).toContain(V3_UNFINISHED.complete.says);
        expect(blocked.text).toContain(resolve("applied"));
        expect(blocked.text).not.toContain(resolve("rolled-back"));
        expect(blocked.text).not.toContain("intermediate v3");

        expect(prisma(prismaBin, dbUrl, "resolve", "--applied", UPGRADE_MIGRATION)).toMatchObject({
          status: 0,
        });
        expect((await settledReadiness(dbUrl)).result).toMatchObject({ ok: true, outcome: 3 });
        const deploy = prisma(prismaBin, dbUrl, "deploy");
        expect(deploy).toMatchObject({ status: 0 });
        expect(deploy.output).toContain("No pending migrations");
        expect((await client.query('SELECT id FROM "User" WHERE id = $1', ["kept"])).rows).toEqual([
          { id: "kept" },
        ]);
      } finally {
        await client.end();
      }
    },
    60000
  );
});

describe("v3 upgrade failing-invariant migration rollback (#998)", () => {
  it("times out under contention without applying schema changes", async () => {
    const { dbUrl } = await createFloorSchema("upgrade_contention");
    const writer = new Client({ connectionString: dbUrl });
    const upgrade = new Client({ connectionString: dbUrl });
    await writer.connect();
    await upgrade.connect();
    try {
      await writer.query('BEGIN; LOCK TABLE "User" IN ROW EXCLUSIVE MODE');
      const sql = fs.readFileSync(
        path.join("prisma/postgres-migrations", UPGRADE_MIGRATION, "migration.sql"),
        "utf8"
      );
      await upgrade.query("SET statement_timeout = '21s'");
      await expect(upgrade.query(sql)).rejects.toMatchObject({ code: "55P03" });
      expect(
        (await upgrade.query(`SELECT to_regclass('"DeliveryDiagnostic"') AS diagnostic`)).rows
      ).toEqual([{ diagnostic: null }]);
    } finally {
      await writer.query("ROLLBACK");
      await Promise.all([writer.end(), upgrade.end()]);
    }
  }, 45000);
  it("probes the same locks first and leaves a busy database untouched", async () => {
    const { dbUrl } = await createFloorSchema("lock_probe");
    const { upgradeLocksFree } = createRequire(import.meta.url)("../../scripts/migrate-db.js");
    const writer = new Client({ connectionString: dbUrl });
    await writer.connect();
    const history = async () =>
      (await writer.query("SELECT count(*)::int AS n FROM _prisma_migrations")).rows[0].n;
    try {
      const before = await history();
      await writer.query('BEGIN; LOCK TABLE "User" IN ROW EXCLUSIVE MODE');
      const quick = { attempts: 2, lockTimeoutMs: 100, delayMs: 10 };
      expect(await upgradeLocksFree(dbUrl, quick)).toBe(false);
      // Released while the probe is waiting: it goes ahead by itself.
      const waiting = upgradeLocksFree(dbUrl, { attempts: 50, lockTimeoutMs: 100, delayMs: 50 });
      await new Promise((resolve) => setTimeout(resolve, 300));
      await writer.query("ROLLBACK");
      expect(await waiting).toBe(true);
      // Nothing recorded, and the probe holds no locks of its own.
      expect(await history()).toBe(before);
      await writer.query("SET lock_timeout = '500ms'");
      await writer.query('BEGIN; LOCK TABLE "User" IN ACCESS EXCLUSIVE MODE; ROLLBACK');
    } finally {
      await writer.end();
    }
  }, 45000);
  it("records an early identity guard failure without applying any v3 schema", async () => {
    const { dbUrl, prismaBin } = await createFloorSchema("identity_failure");
    const client = new Client({ connectionString: dbUrl });
    await client.connect();
    try {
      await client.query(
        `INSERT INTO "User"(id,email) VALUES ('first','First@example.test'),('second','first@example.test'),
          ('third','Bad..dots@example.test'),('fourth','bad..dots@example.test')`
      );
      const deploy = spawnSync(prismaBin, ["migrate", "deploy"], {
        encoding: "utf8",
        env: { ...process.env, DATABASE_URL: dbUrl },
      });
      expect(deploy.status).not.toBe(0);
      expect(deploy.stderr + deploy.stdout).toContain("Identity precheck failed");
      expect(
        (
          await client.query(
            `SELECT finished_at,rolled_back_at, to_regclass('"DeliveryDiagnostic"') AS diagnostic FROM _prisma_migrations WHERE migration_name=$1`,
            [UPGRADE_MIGRATION]
          )
        ).rows
      ).toEqual([{ finished_at: null, rolled_back_at: null, diagnostic: null }]);
      expect((await client.query('SELECT email FROM "User" ORDER BY id')).rows).toEqual([
        { email: "First@example.test" },
        { email: "bad..dots@example.test" },
        { email: "first@example.test" },
        { email: "Bad..dots@example.test" },
      ]);
    } finally {
      await client.end();
    }
  });
  // No v2.x release can hold this value (#1059). If one appears, stop instead of guessing.
  it("stops with a named error on a reminder more than 8,760 hours ahead", async () => {
    const { dbUrl, prismaBin } = await createFloorSchema("reminder_limit");
    const client = new Client({ connectionString: dbUrl });
    await client.connect();
    try {
      await client.query(`
        INSERT INTO "User" (id, email, role) VALUES ('far-host', 'far@example.test', 'HOST');
        INSERT INTO "Event" (id, slug, title, "startAt", "hostId", status, visibility, "updatedAt")
        VALUES ('far-evt', 'far-evt', 'Far', now() + interval '3 years', 'far-host', 'PUBLISHED', 'PUBLIC', now());
        INSERT INTO "EventReminderSettings" (id, "eventId", "emailHoursBefore", "emailDayBefore", "nudgeUnresponded")
        VALUES ('far-rs', 'far-evt', 8761, false, false);
      `);
      const deploy = spawnSync(prismaBin, ["migrate", "deploy"], {
        encoding: "utf8",
        env: { ...process.env, DATABASE_URL: dbUrl },
      });
      expect(deploy.status).not.toBe(0);
      expect(deploy.stdout + deploy.stderr).toContain(
        "EventReminderSettings slot far-evt:reminder:8761 missing from NotificationSchedule"
      );
      expect(
        (await client.query('SELECT "emailHoursBefore" FROM "EventReminderSettings"')).rows
      ).toEqual([{ emailHoursBefore: 8761 }]);
      expect((await client.query('SELECT id FROM "NotificationSchedule"')).rows).toEqual([]);
    } finally {
      await client.end();
    }
  }, 60000);
  it("rolls back the entire atomic migration on invariant violation and triggers Outcome 2 + P3009", async () => {
    const { schemaName, dbUrl, prismaBin } = await createFloorSchema("phase7_rollback");

    const violation =
      "v3 upgrade invariant failed: EventReminderSettings slot rb-evt:reminder:1 missing from NotificationSchedule";
    const client = new Client({ connectionString: dbUrl });
    await client.connect();
    try {
      await client.query(
        fs.readFileSync("scripts/upgrade-rehearsal/invalid-reminder-schedule.sql", "utf8")
      );
    } finally {
      await client.end();
    }

    // Attempt full v3 upgrade migrate deploy against repository migrations: must fail on invariant
    const deployRes = spawnSync(prismaBin, ["migrate", "deploy"], {
      encoding: "utf8",
      env: { ...process.env, DATABASE_URL: dbUrl },
    });
    expect(deployRes.status).not.toBe(0);
    expect(deployRes.stdout + deployRes.stderr).toContain(violation);

    // Verify full transactional rollback & failed _prisma_migrations row
    const verify = new Client({ connectionString: dbUrl });
    await verify.connect();
    try {
      const failedRows = await verify.query(
        `SELECT migration_name, finished_at, rolled_back_at, logs FROM _prisma_migrations WHERE migration_name = $1`,
        [UPGRADE_MIGRATION]
      );
      expect(failedRows.rows).toHaveLength(1);
      expect(failedRows.rows[0].finished_at).toBeNull();
      expect(failedRows.rows[0].rolled_back_at).toBeNull();
      expect(failedRows.rows[0].logs ?? "").toContain(violation);

      // Event.hostAlertsEnabled must NOT be left behind
      const newCol = await verify.query(
        `SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'Event' AND column_name = 'hostAlertsEnabled'`,
        [schemaName]
      );
      expect(newCol.rows).toHaveLength(0);

      // Legacy tables, columns, and enum must all remain intact
      const legacyTables = await verify.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_name IN ('EventReminderSettings', 'SentReminder') ORDER BY table_name`,
        [schemaName]
      );
      expect(legacyTables.rows.map((r) => r.table_name)).toEqual([
        "EventReminderSettings",
        "SentReminder",
      ]);

      const legacyCols = await verify.query(
        `SELECT table_name, column_name FROM information_schema.columns
         WHERE table_schema = $1
           AND (
             (table_name = 'Event' AND column_name IN ('hostAlertEmail', 'hostAlertSms'))
             OR (table_name = 'User' AND column_name IN ('emailNotifications', 'smsNotifications', 'notificationChannel'))
           )
         ORDER BY table_name, column_name`,
        [schemaName]
      );
      expect(legacyCols.rows).toHaveLength(5);

      const legacyEnum = await verify.query(
        `SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE t.typname = 'NotificationChannel' AND n.nspname = $1`,
        [schemaName]
      );
      expect(legacyEnum.rows).toHaveLength(1);
    } finally {
      await verify.end();
    }

    // Readiness guard must fail closed with Outcome 2 (unresolved_migration)
    const blocked = await settledReadiness(dbUrl);
    expect(blocked.result).toMatchObject({
      ok: false,
      outcome: 2,
      reason: "unresolved_migration",
      v3Schema: "absent",
    });
    expect(blocked.text).toContain(V3_UNFINISHED.absent.says);
    expect(blocked.text).toContain(resolve("rolled-back"));
    expect(blocked.text).not.toContain(resolve("applied"));

    // migrate-db.js must report P3009 and stop without retrying
    const backupRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rsvp-p7-bk-"));
    tempDirs.push(backupRoot);
    for (const entry of ["prisma", "prisma.config.ts", "package.json", "node_modules", "scripts"]) {
      fs.symlinkSync(path.join(process.cwd(), entry), path.join(backupRoot, entry));
    }
    // A failing pg_dump proves that none is attempted.
    const dump = path.join(backupRoot, "pg_dump");
    fs.writeFileSync(dump, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    const probe = () =>
      spawnSync(process.execPath, [path.join(backupRoot, "scripts", "migrate-db.js")], {
        cwd: backupRoot,
        encoding: "utf8",
        env: { ...process.env, DATABASE_URL: dbUrl, PATH: `${backupRoot}:${process.env.PATH}` },
      });
    // A snapshot now would only push out the one from before the failure.
    const migrateDbRes = probe();
    expect(migrateDbRes.stderr).toContain("taking no new one");
    expect(migrateDbRes.stderr).not.toContain("backup failed");
    expect(migrateDbRes.status).not.toBe(0);
    const combined = migrateDbRes.stdout + migrateDbRes.stderr;
    expect(combined).toContain("P3009");
    expect(combined).not.toContain("retrying in");

    // After a real rollback the printed command clears the way for a new attempt.
    expect(prisma(prismaBin, dbUrl, "resolve", "--rolled-back", UPGRADE_MIGRATION)).toMatchObject({
      status: 0,
    });
    expect((await settledReadiness(dbUrl)).result).toMatchObject({ outcome: 6 });
  }, 60000);

  it.each([
    { label: "organizer", id: "noncanonical-org-1", useEvent: true },
    { label: "profile", id: "noncanonical-prof-1", useEvent: false },
  ])(
    "rejects noncanonical $label NotificationSettings rows before dropping legacy data",
    async ({ id, useEvent }) => {
      const { schemaName, dbUrl, prismaBin } = await createFloorSchema("phase7_noncanon");
      const client = new Client({ connectionString: dbUrl });
      await client.connect();
      try {
        await client.query(`
          INSERT INTO "User" (id, email, role) VALUES ('nc-host', 'nc@example.test', 'HOST')
        `);
        await client.query(`
          INSERT INTO "Event" (id, slug, title, "startAt", "hostId", status, visibility, "hostAlertEmail", "hostAlertSms", "updatedAt")
          VALUES ('nc-evt', 'nc-evt', 'Noncanonical Event', '2099-01-01', 'nc-host', 'PUBLISHED', 'PUBLIC', false, true, NOW())
        `);
        await client.query(
          `INSERT INTO "NotificationSettings" (id, "userId", "eventId", "legacyChannels")
           VALUES ($1, 'nc-host', $2, ARRAY['sms']::TEXT[])`,
          [id, useEvent ? "nc-evt" : null]
        );
      } finally {
        await client.end();
      }

      const deployRes = spawnSync(prismaBin, ["migrate", "deploy"], {
        encoding: "utf8",
        env: { ...process.env, DATABASE_URL: dbUrl },
      });
      expect(deployRes.status).not.toBe(0);
      expect(deployRes.stdout + deployRes.stderr).toContain("v3 upgrade invariant failed");

      const verify = new Client({ connectionString: dbUrl });
      await verify.connect();
      try {
        const newCol = await verify.query(
          `SELECT 1 FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'Event' AND column_name = 'hostAlertsEnabled'`,
          [schemaName]
        );
        expect(newCol.rows).toHaveLength(0);
        const existingRow = await verify.query(
          `SELECT id FROM "NotificationSettings" WHERE id = $1`,
          [id]
        );
        expect(existingRow.rows).toHaveLength(1);
      } finally {
        await verify.end();
      }
    },
    60000
  );
});
