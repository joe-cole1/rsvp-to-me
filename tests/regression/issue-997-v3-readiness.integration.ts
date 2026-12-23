// The June 2026 squash left finished historical rows on supported PostgreSQL installations.
// Pending deletion blocked setup but escaped readiness. Legacy SMS-only users had no warning.
// Root cause (#997): Phase 6 upgrades require a read-only PostgreSQL preflight guard
// before running migrations so unsupported baselines (v1.5.0 / v2.0.0), failed/future
// migrations, login-identity conflicts, corrupt secrets, and total admin lockouts
// fail closed without modifying database state.
// v3.0.0 QC: an unfinished v3 upgrade always got the advice to mark it rolled back, even
// while PostgreSQL was still running it or when the schema was neither v2.2.1 nor v3.
import { createServer, type AddressInfo, type Server } from "node:net";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { Client } from "pg";
import readiness from "@/scripts/check-v3-readiness.cjs";
import policy from "@/lib/delivery-policy.cjs";

const {
  V2_FIRST_MIGRATION,
  V3_REQUIRED_FLOOR_MIGRATION,
  V3_MARKER_MIGRATION,
  V3_UNFINISHED,
  checkV3Readiness,
  evaluateReadinessInTransaction,
  listImageMigrations,
  smtpOffersTls,
} = readiness;
const { RETIRED_V3 } = createRequire(import.meta.url)("../../scripts/v3-migrations.cjs");
const { migrationState } = createRequire(import.meta.url)("../../scripts/migrate-db.js");
const { encryptConfigValue } = policy;

const baseUrl =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:5432/rsvp_test";
const testSecret = "v3-readiness-integration-secret-0123456789";

function dbUrlWithSchema(schema: string): string {
  const url = new URL(baseUrl);
  url.searchParams.set("options", `-c search_path=${schema}`);
  return url.toString();
}

const createdSchemas: string[] = [];
let sharedSchema = "";
let sharedDbUrl = "";

async function resetTempSchema(client: Client) {
  await client.query(`
    DROP TABLE IF EXISTS "_prisma_migrations", "User", "SystemConfig", "NotificationConnection", "SignInMethod", "AccountLoginIdentity", "Passkey", "CronLock" CASCADE;
  `);
}

async function ensureTempSchema(): Promise<string> {
  if (sharedDbUrl) return sharedDbUrl;
  const schemaName = `v3_readiness_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  createdSchemas.push(schemaName);
  const admin = new Client({ connectionString: baseUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE SCHEMA IF NOT EXISTS "${schemaName}"`);
  } finally {
    await admin.end();
  }
  sharedSchema = schemaName;
  sharedDbUrl = dbUrlWithSchema(schemaName);
  return sharedDbUrl;
}

async function withTempDb(fn: (client: Client, dbUrl: string) => Promise<void>) {
  const dbUrl = await ensureTempSchema();
  const client = new Client({ connectionString: dbUrl });
  await client.connect();
  try {
    await resetTempSchema(client);
    await fn(client, dbUrl);
  } finally {
    await client.end().catch(() => {});
  }
}

async function createMigrationsTable(client: Client) {
  await client.query(`
    CREATE TABLE "_prisma_migrations" (
      id VARCHAR(36) PRIMARY KEY,
      checksum VARCHAR(64) NOT NULL,
      finished_at TIMESTAMPTZ,
      migration_name VARCHAR(255) NOT NULL,
      logs TEXT,
      rolled_back_at TIMESTAMPTZ,
      started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      applied_steps_count INTEGER NOT NULL DEFAULT 0
    )
  `);
}

async function seedMigration(
  client: Client,
  migrationName: string,
  opts: { finished?: boolean; rolledBack?: boolean } = {}
) {
  const finished = opts.finished !== false;
  const rolledBack = opts.rolledBack === true;
  await client.query(
    `INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, rolled_back_at, applied_steps_count)
     VALUES ($1, '0', $2, $3, $4, $5)`,
    [
      randomUUID(),
      finished ? new Date() : null,
      migrationName,
      rolledBack ? new Date() : null,
      finished ? 1 : 0,
    ]
  );
}

async function createFloorSchema(client: Client) {
  await client.query(`
    CREATE TABLE "User" (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE,
      phone TEXT UNIQUE,
      name TEXT,
      role TEXT NOT NULL DEFAULT 'HOST',
      "preferredLocale" TEXT,

      "deletionScheduledAt" TIMESTAMPTZ
    );
    CREATE TABLE "SystemConfig" (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
}

function makeLogger() {
  const logs: string[] = [];
  const warns: string[] = [];
  const errors: string[] = [];
  return {
    logs,
    warns,
    errors,
    logger: {
      log: (m: string) => logs.push(m),
      warn: (m: string) => warns.push(m),
      error: (m: string) => errors.push(m),
    },
  };
}

describe("#997 v3 readiness guard PostgreSQL integration", () => {
  beforeAll(async () => {
    expect(
      listImageMigrations(path.join(process.cwd(), "prisma", "postgres-migrations")).has(
        V3_MARKER_MIGRATION
      )
    ).toBe(true);
    await ensureTempSchema();
  }, 60_000);

  afterAll(async () => {
    const admin = new Client({ connectionString: baseUrl });
    await admin.connect().catch(() => null);
    try {
      for (const schemaName of createdSchemas) {
        await admin.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`).catch(() => {});
      }
      if (sharedSchema) sharedDbUrl = "";
    } finally {
      await admin.end().catch(() => {});
    }
  }, 60_000);

  it("enforces read-only transactions and handles outcomes 1–5 + completed marker + later failure", async () => {
    await withTempDb(async (client, dbUrl) => {
      const cap1 = makeLogger();
      // Outcome 1: no _prisma_migrations table -> fresh install passes
      expect(await checkV3Readiness({ databaseUrl: dbUrl, logger: cap1.logger })).toMatchObject({
        ok: true,
        outcome: 1,
      });

      // Verify BEGIN TRANSACTION READ ONLY prevents writes inside the same client flow
      await client.query("BEGIN TRANSACTION READ ONLY");
      await expect(client.query(`CREATE TABLE should_fail (x INT)`)).rejects.toMatchObject({
        code: "25006",
      });
      await client.query("ROLLBACK");

      await createMigrationsTable(client);
      // Empty _prisma_migrations -> Outcome 1
      expect(
        await checkV3Readiness({ databaseUrl: dbUrl, logger: makeLogger().logger })
      ).toMatchObject({
        ok: true,
        outcome: 1,
      });

      // Outcome 4: pre-v2 migration only -> v1.5.0 -> v2.2.1 -> v3.0.0 rejection
      await seedMigration(client, "20260623000000_init");
      const cap4 = makeLogger();
      expect(await checkV3Readiness({ databaseUrl: dbUrl, logger: cap4.logger })).toMatchObject({
        ok: false,
        outcome: 4,
        reason: "unsupported_v1_floor",
      });
      expect(cap4.errors.join("\n")).toContain("v1.5.0 -> v2.2.1 -> v3.0.0");

      // Outcome 5: v2 first migration completed without v2.2.1 floor -> rejected
      await seedMigration(client, V2_FIRST_MIGRATION);
      const cap5 = makeLogger();
      expect(await checkV3Readiness({ databaseUrl: dbUrl, logger: cap5.logger })).toMatchObject({
        ok: false,
        outcome: 5,
        reason: "unsupported_v2_floor",
      });
      expect(cap5.errors.join("\n")).toContain("v2.2.1");

      // Failed migration blocks (Outcome 2), even if marker is present later
      await seedMigration(client, V3_REQUIRED_FLOOR_MIGRATION);
      await seedMigration(client, "20261210120000_broken_attempt", { finished: false });
      expect(
        await checkV3Readiness({
          databaseUrl: dbUrl,
          env: { RSVP_V3_ACCEPT_NO_ADMIN_ROUTE: "1", NODE_ENV: "production" },
          logger: makeLogger().logger,
        })
      ).toMatchObject({ ok: false, outcome: 2, reason: "unresolved_migration" });

      // Mark that failed attempt rolled back -> Outcome 2 clears; add marker -> Outcome 3 passes
      await client.query(
        `UPDATE "_prisma_migrations" SET rolled_back_at = now() WHERE migration_name = '20261210120000_broken_attempt'`
      );
      await seedMigration(client, V3_MARKER_MIGRATION);
      expect(
        await checkV3Readiness({ databaseUrl: dbUrl, logger: makeLogger().logger })
      ).toMatchObject({ ok: true, outcome: 3 });

      // Completed marker + unknown newer migration -> blocked as downgrade (Outcome 2)
      await seedMigration(client, "20990101000000_future_release");
      expect(
        await checkV3Readiness({
          databaseUrl: dbUrl,
          env: { RSVP_V3_ACCEPT_NO_ADMIN_ROUTE: "1", NODE_ENV: "production" },
          logger: makeLogger().logger,
        })
      ).toMatchObject({ ok: false, outcome: 2, reason: "unknown_migration" });
    });
  }, 60_000);

  it("recognizes only finished June squash records and still requires the v2.2.1 floor", async () => {
    await withTempDb(async (client, dbUrl) => {
      await createMigrationsTable(client);
      const retired = [
        "20260620000000_init",
        "20260622213459_add_gradient_colors",
        "20260623000001_add_theme_presets",
        "20260623000002_theme_preset_month",
        "20260623100001_add_deletion_fields",
      ];
      expect(readiness.LEGACY_SQUASHED_MIGRATIONS).toEqual(new Set(retired));
      for (const name of retired) await seedMigration(client, name);
      const check = () =>
        checkV3Readiness({
          databaseUrl: dbUrl,
          env: { NODE_ENV: "production", EMAIL_PROVIDER: "smtp", SMTP_HOST: "smtp.example.org" },
          logger: makeLogger().logger,
        });
      expect(await check()).toMatchObject({ ok: false, outcome: 4 });
      const image = listImageMigrations(path.join(process.cwd(), "prisma", "postgres-migrations"));
      for (const name of image)
        if (name < V3_REQUIRED_FLOOR_MIGRATION) await seedMigration(client, name);
      expect(await check()).toMatchObject({ ok: false, outcome: 5 });
      await seedMigration(client, V3_REQUIRED_FLOOR_MIGRATION);
      await client.query(`CREATE TABLE "User" (id text PRIMARY KEY,name text,role text,email text,phone text);
 INSERT INTO "User" VALUES ('admin','Admin','ADMIN','admin@example.org',NULL),('local','Local','GUEST',NULL,'5551234567'),('both','Both','HOST','both@example.org','5551234568'),('international','Intl','HOST',NULL,'+15551234569')`);
      expect(await check()).toMatchObject({
        ok: true,
        outcome: 6,
        viableAdmins: 1,
        legacyNonE164SmsOnlyUsers: 1,
      });
      const future = "20270101000000_future_v3_1";
      await seedMigration(client, future);
      expect(await check()).toMatchObject({
        ok: false,
        outcome: 2,
        reason: "unknown_migration",
        migrations: [future],
      });
      await client.query("DELETE FROM _prisma_migrations WHERE migration_name=$1", [future]);
      await seedMigration(client, retired[0], { finished: false });
      expect(await check()).toMatchObject({
        ok: false,
        outcome: 2,
        reason: "unresolved_migration",
      });
    });
  });
  it("tells the v3 upgrade, ordinary migrations and finished databases apart", async () => {
    const ordinary = "20270101000000_ordinary_change";
    await withTempDb(async (client, url) => {
      expect(await migrationState(url)).toBe("current");
      await createMigrationsTable(client);
      expect(await migrationState(url)).toBe("current");
      await seedMigration(client, V3_REQUIRED_FLOOR_MIGRATION);
      expect(await migrationState(url)).toBe("v3");
      await seedMigration(client, V3_MARKER_MIGRATION, { finished: false, rolledBack: true });
      expect(await migrationState(url)).toBe("v3");
      for (const name of listImageMigrations("prisma/postgres-migrations"))
        if (name !== V3_REQUIRED_FLOOR_MIGRATION) await seedMigration(client, name);
      expect(await migrationState(url)).toBe("current");
      const newer = mkdtempSync(path.join(tmpdir(), "rsvp-migrations-"));
      mkdirSync(path.join(newer, ordinary));
      try {
        expect(await migrationState(url, newer)).toBe("pending");
      } finally {
        rmSync(newer, { recursive: true });
      }
      await seedMigration(client, ordinary, { finished: false, rolledBack: false });
      expect(await migrationState(url)).toBe("unresolved");
    });
  });

  it("rejects intermediate builds even after rollback or with the recovery override", async () => {
    await withTempDb(async (client, url) => {
      await createMigrationsTable(client);
      await seedMigration(client, V3_REQUIRED_FLOOR_MIGRATION);
      for (const name of RETIRED_V3) {
        for (const rolledBack of [true, false]) {
          await seedMigration(client, name, { finished: !rolledBack, rolledBack });
          expect(
            await checkV3Readiness({
              databaseUrl: url,
              env: { RSVP_V3_ACCEPT_NO_ADMIN_ROUTE: "1" },
              logger: makeLogger().logger,
            })
          ).toMatchObject({ ok: false, reason: "intermediate_v3" });
          expect(
            (await client.query("DELETE FROM _prisma_migrations WHERE migration_name=$1", [name]))
              .rowCount
          ).toBe(1);
        }
      }
      await client.query('CREATE TABLE "SignInMethod" (id text)');
      expect(
        await checkV3Readiness({ databaseUrl: url, logger: makeLogger().logger })
      ).toMatchObject({ ok: false, reason: "intermediate_v3" });
    });
  });
  it("waits for a running v3 upgrade before it judges the schema", async () => {
    await withTempDb(async (client, databaseUrl) => {
      await createMigrationsTable(client);
      await seedMigration(client, V2_FIRST_MIGRATION);
      await seedMigration(client, V3_REQUIRED_FLOOR_MIGRATION);
      await client.query('CREATE TABLE "CronLock" (id text)');
      const check = async () => {
        const cap = makeLogger();
        const result = await checkV3Readiness({ databaseUrl, logger: cap.logger });
        return { result, text: cap.errors.join("\n") };
      };
      const other = new Client({ connectionString: databaseUrl });
      await other.connect();
      try {
        // Unfinished, then marked as rolled back while the server is still busy.
        for (const rolledBack of [false, true]) {
          await seedMigration(client, V3_MARKER_MIGRATION, { finished: false, rolledBack });
          for (const [lock, release] of [
            ['BEGIN; LOCK TABLE "CronLock" IN ACCESS EXCLUSIVE MODE', "ROLLBACK"],
            // What the Prisma schema engine takes for the whole migrate command.
            ["SELECT pg_advisory_lock(72707369)", "SELECT pg_advisory_unlock(72707369)"],
          ]) {
            await other.query(lock);
            const busy = await check();
            expect(busy.result).toMatchObject({
              ok: false,
              outcome: 2,
              reason: "migration_running",
              v3Schema: "running",
            });
            expect(busy.text).toContain(V3_UNFINISHED.running.says);
            expect(busy.text).not.toContain("--applied");
            expect(busy.text).not.toContain("--rolled-back");
            await other.query(release);
            expect((await check()).result.reason).toBe("unresolved_migration");
          }
          await client.query("DELETE FROM _prisma_migrations WHERE migration_name = $1", [
            V3_MARKER_MIGRATION,
          ]);
        }
      } finally {
        await other.end();
      }
    });
  });

  it("offers no resolve command when the schema is neither v2.2.1 nor v3", async () => {
    await withTempDb(async (client, databaseUrl) => {
      await createMigrationsTable(client);
      await seedMigration(client, V2_FIRST_MIGRATION);
      await seedMigration(client, V3_REQUIRED_FLOOR_MIGRATION);
      const unclear = async () => {
        const cap = makeLogger();
        const result = await checkV3Readiness({ databaseUrl, logger: cap.logger });
        expect(result).toMatchObject({ ok: false, outcome: 2, v3Schema: "unclear" });
        const text = cap.errors.join("\n");
        expect(text).toContain(V3_UNFINISHED.unclear.says);
        expect(text).not.toContain("--applied");
        expect(text).not.toContain("--rolled-back");
        await client.query("DELETE FROM _prisma_migrations WHERE migration_name = $1", [
          V3_MARKER_MIGRATION,
        ]);
      };
      await client.query('CREATE TABLE "SignInMethod" (id text)');
      for (const rolledBack of [false, true]) {
        await seedMigration(client, V3_MARKER_MIGRATION, { finished: false, rolledBack });
        await unclear();
      }
      // An earlier development build is never declared complete or untouched.
      await seedMigration(client, [...RETIRED_V3][0]);
      await seedMigration(client, V3_MARKER_MIGRATION, { finished: false });
      await unclear();
    });
  });

  // v3.0.0 audit F-03 and F-11: v3 requires TLS before an SMTP password and never
  // sends SMTP_PASS to another host. Neither was explained before the upgrade.
  it("explains SMTP settings that stop working, without sending credentials", async () => {
    const received: string[] = [];
    const servers: Server[] = [];
    const relay = async (
      answer: (command: string) => string | null,
      greeting = "220-hi\r\n220 x\r\n"
    ) => {
      const server = createServer((socket) => {
        socket.on("error", () => {});
        socket.on("data", (data) => {
          received.push(String(data));
          const text = answer(String(data));
          if (text) socket.write(text);
        });
        socket.write(greeting);
      });
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      return String((server.address() as AddressInfo).port);
    };
    const plain = await relay(() => "250-relay\r\n250-AUTH PLAIN\r\n250 8BITMIME\r\n");
    const tls = await relay(() => "250-relay\r\n250-STARTTLS\r\n250 8BITMIME\r\n");
    const refuses = await relay(() => "502 no\r\n");
    try {
      await withTempDb(async (client, databaseUrl) => {
        await createMigrationsTable(client);
        await seedMigration(client, V2_FIRST_MIGRATION);
        await seedMigration(client, V3_REQUIRED_FLOOR_MIGRATION);
        await createFloorSchema(client);
        await client.query(
          `INSERT INTO "User" (id,email,name,role) VALUES ('a','admin@example.org','Admin','ADMIN')`
        );
        const login = { SMTP_USER: "private-user", SMTP_PASS: "private-pass" };
        const check = async (env: Record<string, string>) => {
          const cap = makeLogger();
          const result = await checkV3Readiness({
            databaseUrl,
            env: {
              NODE_ENV: "production",
              ENCRYPTION_KEY: testSecret,
              NEXT_PUBLIC_APP_URL: "https://rsvp.example.com",
              SMTP_HOST: "127.0.0.1",
              ...env,
            },
            logger: cap.logger,
          });
          const text = [...cap.warns, ...cap.errors].join("\n");
          expect(text).not.toMatch(/private-|127\.0\.0\.1/);
          return { ok: result.ok, text };
        };
        // A warning never blocks the upgrade.
        const missing = await check({ ...login, SMTP_PORT: plain });
        expect(missing.ok).toBe(true);
        expect(missing.text).toContain("does not offer TLS");
        expect(await check({ ...login, SMTP_PORT: tls })).toEqual({ ok: true, text: "" });
        for (const port of [refuses, "1"]) {
          const unknown = await check({ ...login, SMTP_PORT: port });
          expect(unknown.ok).toBe(true);
          expect(unknown.text).toContain("Could not ask");
        }
        // Implicit TLS and relays without a login keep working, so nothing is asked.
        const asked = received.length;
        expect(await check({ ...login, SMTP_PORT: plain, SMTP_SECURE: "true" })).toEqual({
          ok: true,
          text: "",
        });
        expect(await check({ SMTP_PORT: plain })).toEqual({ ok: true, text: "" });
        expect(received).toHaveLength(asked);
        expect(new Set(received)).toEqual(new Set(["EHLO [127.0.0.1]\r\n"]));

        await client.query(
          `INSERT INTO "SystemConfig" (key,value) VALUES ('email_provider','smtp'),('smtp_host','saved.example.org')`
        );
        const mismatch = await check(login);
        expect(mismatch.ok).toBe(false);
        expect(mismatch.text).toContain("saved in Admin has no matching password");
        expect(mismatch.text).not.toMatch(/Worker|Twilio/);
        // Without another password in the environment the cause is a different one.
        expect((await check({ SMTP_USER: "private-user" })).text).not.toContain(
          "no matching password"
        );
      });
      // A server that never answers costs five seconds at most.
      const silent = await relay(() => null, "");
      expect(await smtpOffersTls({ host: "127.0.0.1", port: Number(silent) }, 100)).toBe("unknown");
    } finally {
      for (const server of servers) server.close();
    }
  });

  it("validates v2 identities, secret integrity, admin loss topologies, and narrow override scope", async () => {
    await withTempDb(async (client, dbUrl) => {
      await createMigrationsTable(client);
      await seedMigration(client, V2_FIRST_MIGRATION);
      await seedMigration(client, V3_REQUIRED_FLOOR_MIGRATION);
      await createFloorSchema(client);

      const baseEnv = {
        NODE_ENV: "production",
        ENCRYPTION_KEY: testSecret,
        NEXT_PUBLIC_APP_URL: "https://rsvp.example.com",
      };

      // Scheduled admins still block setup
      await client.query(`
        INSERT INTO "User" (id, email, phone, name, role, "deletionScheduledAt") VALUES
          ('system', NULL, NULL, 'System', 'ADMIN', NULL),
          ('legacy-del', NULL, NULL, 'Deleted User', 'ADMIN', NULL),
          ('sched-del', 's@example.com', NULL, 'Sched', 'ADMIN', now() + interval '1 day');
      `);
      const check = (env: Record<string, string> = {}, cap = makeLogger()) =>
        checkV3Readiness({ databaseUrl: dbUrl, env: { ...baseEnv, ...env }, logger: cap.logger });
      const retired = { EMAIL_PROVIDER: "cloudflare" };
      expect(await check(retired)).toMatchObject({ ok: false, reason: "no_viable_admin_route" });
      expect(await check({ ...retired, RSVP_V3_ACCEPT_NO_ADMIN_ROUTE: "1" })).toMatchObject({
        ok: true,
        override: true,
      });
      const warning = makeLogger();
      expect(
        await check({ EMAIL_PROVIDER: "smtp", SMTP_HOST: "smtp.example.org" }, warning)
      ).toMatchObject({ ok: true, viableAdmins: 1 });
      expect(warning.warns.join(" ")).toContain("cancel deletion");
      await client.query(`UPDATE "User" SET role='GUEST' WHERE id='sched-del'`);
      expect(await check()).toMatchObject({ ok: true, totalAdmins: 0 });
      await client.query(`
 INSERT INTO "User" (id,name,role,phone,email) VALUES ('local','Local','GUEST','5551234567',NULL),('both','Both','GUEST','5551234568','both@example.org'),('intl','Intl','GUEST','+15551234569',NULL);
`);
      const aggregate = makeLogger();
      expect(await check({}, aggregate)).toMatchObject({ ok: true, legacyNonE164SmsOnlyUsers: 1 });
      expect(aggregate.warns.join(" ")).toContain("1 non-admin");
      expect(aggregate.warns.join(" ")).not.toMatch(/555123|both@/);

      // Live admin reliant only on retired Twilio SMS -> blocked, override unlocks ONLY this check
      await client.query(`
        INSERT INTO "User" (id, email, phone, name, role) VALUES
          ('admin-sms', NULL, '+15551234567', 'Admin SMS', 'ADMIN');
        INSERT INTO "SystemConfig" (key, value) VALUES
          ('sms_provider', 'twilio'),
          ('twilio_account_sid', 'AC123'),
          ('twilio_auth_token', '${encryptConfigValue("twilio-secret", testSecret)}');
      `);

      const blockedSms = makeLogger();
      expect(
        await checkV3Readiness({ databaseUrl: dbUrl, env: baseEnv, logger: blockedSms.logger })
      ).toMatchObject({ ok: false, outcome: 6, reason: "no_viable_admin_route", totalAdmins: 1 });
      expect(blockedSms.errors.join("\n")).not.toContain("twilio-secret");

      const overrideCap = makeLogger();
      expect(
        await checkV3Readiness({
          databaseUrl: dbUrl,
          env: { ...baseEnv, RSVP_V3_ACCEPT_NO_ADMIN_ROUTE: "1" },
          logger: overrideCap.logger,
        })
      ).toMatchObject({ ok: true, outcome: 6, override: true, totalAdmins: 1, viableAdmins: 0 });
      expect(overrideCap.warns.join("\n")).toContain("RSVP_V3_ACCEPT_NO_ADMIN_ROUTE=1");

      // Missing/wrong ENCRYPTION_KEY cannot be bypassed even with override
      expect(
        await checkV3Readiness({
          databaseUrl: dbUrl,
          env: { NODE_ENV: "production", RSVP_V3_ACCEPT_NO_ADMIN_ROUTE: "1" },
          logger: makeLogger().logger,
        })
      ).toMatchObject({ ok: false, outcome: 6, reason: "missing_encryption_key" });

      expect(
        await checkV3Readiness({
          databaseUrl: dbUrl,
          env: {
            NODE_ENV: "production",
            ENCRYPTION_KEY: "wrong-key",
            RSVP_V3_ACCEPT_NO_ADMIN_ROUTE: "1",
          },
          logger: makeLogger().logger,
        })
      ).toMatchObject({
        ok: false,
        outcome: 6,
        reason: "corrupt_secret",
        key: "twilio_auth_token",
      });

      // Add a viable email administrator alongside the retired SMS route.
      Object.assign(baseEnv, { EMAIL_PROVIDER: "smtp", SMTP_HOST: "smtp.example.org" });
      await client.query(
        `INSERT INTO "User" (id,email,name,role) VALUES ('admin-email','admin@example.org','Email Admin','ADMIN')`
      );
      const partial = makeLogger();
      expect(
        await checkV3Readiness({ databaseUrl: dbUrl, env: baseEnv, logger: partial.logger })
      ).toMatchObject({ ok: true, outcome: 6, totalAdmins: 2, viableAdmins: 1, losingAdmins: 1 });
      expect(partial.warns.join("\n")).toContain("1 of 2");

      for (const id of ["admin-email", "admin-sms"]) {
        await client.query(
          `UPDATE "User" SET "deletionScheduledAt"=CASE WHEN id=$1 THEN now() END WHERE id IN ('admin-email','admin-sms')`,
          [id]
        );
        const cap = makeLogger();
        expect(await check({}, cap)).toMatchObject({ ok: true, viableAdmins: 1, totalAdmins: 2 });
        expect(cap.warns.join(" ")).toContain(
          id === "admin-email" ? "appoint another" : "block /setup"
        );
      }
      // A mistyped guest or host contact only warns, and no value is printed (F-02).
      await client.query(
        `INSERT INTO "User" (id,email,phone,name,role) VALUES ('typo','jane..doe@example.org',NULL,'Typo','GUEST'),('typo-host',NULL,'1234567890123456','Typo Host','HOST')`
      );
      const typo = makeLogger();
      expect(await check({}, typo)).toMatchObject({ ok: true, outcome: 6 });
      expect(typo.warns.join(" ")).toContain(
        "malformed_email=1, malformed_sms=1; hosts affected: 1"
      );
      expect(typo.warns.join(" ")).toContain("node scripts/check-login-identities.cjs");
      expect(typo.warns.join(" ")).not.toMatch(/jane|1234567890/);
      await client.query(`UPDATE "User" SET role='ADMIN' WHERE id='typo'`);
      expect(await check({ RSVP_V3_ACCEPT_NO_ADMIN_ROUTE: "1" })).toMatchObject({
        ok: false,
        reason: "identity_check_failed",
        counts: { malformed_email: 1 },
      });
      await client.query(`DELETE FROM "User" WHERE id IN ('typo','typo-host')`);
      // Even a viable administrator and an override cannot bypass a collision.
      await client.query(
        `INSERT INTO "User" (id,email,name,role) VALUES ('collision','ADMIN@example.org','Collision','GUEST')`
      );
      expect(
        await checkV3Readiness({
          databaseUrl: dbUrl,
          env: { ...baseEnv, RSVP_V3_ACCEPT_NO_ADMIN_ROUTE: "1" },
          logger: makeLogger().logger,
        })
      ).toMatchObject({ ok: false, outcome: 6, reason: "identity_check_failed" });

      const conflict = makeLogger();
      await check({}, conflict);
      expect(conflict.errors.join(" ")).toContain("node scripts/check-login-identities.cjs");
      expect(conflict.errors.join(" ")).not.toContain("npm run");
      // Direct evaluateReadinessInTransaction works cleanly under READ ONLY
      await client.query("BEGIN TRANSACTION READ ONLY");
      const direct = await evaluateReadinessInTransaction(client, {
        env: baseEnv,
        migrationsDir: path.join(process.cwd(), "prisma", "postgres-migrations"),
        log: makeLogger().logger,
      });
      await client.query("ROLLBACK");
      expect(direct.ok).toBe(false);
    });
  }, 60_000);
});
