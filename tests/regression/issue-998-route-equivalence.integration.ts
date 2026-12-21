// Stale v1 sent markers must not consume schedules re-armed by v2 postponements.
// Root cause (#998): v3 upgrade drops legacy hostAlertEmail/hostAlertSms, User notification flags,
// and EventReminderSettings/SentReminder tables after verified backfill. Route resolution and
// NotificationSchedule consumedAt markers must remain equivalent across all 4 alert combinations,
// missing organizer rows, existing v2 overrides, personal Apprise endpoints, revoked bindings,
// disabled channels, and newly added organizers post-upgrade.

import "@/tests/helpers/english-request-locale";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "@/tests/integration/helpers/db";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: vi.fn(), set: vi.fn() }) }));

import {
  resolveHostRecipients,
  describeOrganizerRoutes,
  offeredChannels,
} from "@/lib/notifications/service";
import { resolveRecipients, recipientSelect } from "@/lib/notifications/resolve";
import { encryptConfig } from "@/lib/crypto";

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
  const dstRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rsvp-p7-equiv-"));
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

async function createFloorSchema() {
  const schemaName = `phase7_equiv_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  tempSchemas.push(schemaName);
  const admin = new Client({ connectionString: baseUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE SCHEMA "${schemaName}"`);
  } finally {
    await admin.end();
  }

  const preMigrationsDir = copyMigrationsUpTo(FLOOR_MIGRATION);
  tempDirs.push(preMigrationsDir);
  const tempUrl = withSchema(baseUrl, schemaName);

  const schemaTmp = fs.mkdtempSync(path.join(os.tmpdir(), "rsvp-p7-schema-"));
  tempDirs.push(schemaTmp);
  fs.writeFileSync(
    path.join(schemaTmp, "schema.prisma"),
    `datasource db {\n  provider = "postgresql"\n}\n`
  );
  fs.writeFileSync(
    path.join(schemaTmp, "prisma.config.mjs"),
    `export default {\n  schema: "schema.prisma",\n  migrations: { path: ${JSON.stringify(preMigrationsDir)} },\n  datasource: { url: ${JSON.stringify(tempUrl)} },\n};\n`
  );

  execFileSync(
    path.join(process.cwd(), "node_modules", ".bin", "prisma"),
    ["migrate", "deploy", "--config", path.join(schemaTmp, "prisma.config.mjs")],
    { stdio: "pipe", env: { ...process.env, DATABASE_URL: tempUrl } }
  );
  return { schemaName, tempUrl };
}

describe("v3 upgrade verified backfill & behavioral route equivalence (#998)", () => {
  beforeEach(async () => {
    await truncateAll();
    vi.stubEnv("EMAIL_PROVIDER", "smtp");
    vi.stubEnv("SMTP_HOST", "smtp.example.test");
    vi.stubEnv("EMAIL_FROM", "ci@example.com");
    vi.stubEnv("SMS_PROVIDER", "apprise");
    vi.stubEnv("APPRISE_API_URL", "http://apprise:8000");
    vi.stubEnv("APPRISE_SMS_URL", "msgbird://" + "a".repeat(25) + "/+15550001000");
  });

  it("backfills all 4 (hostAlertEmail, hostAlertSms) combinations, preserves existing v2 rows & consumedAt, and drops legacy schema cleanly", async () => {
    const { schemaName, tempUrl } = await createFloorSchema();
    const client = new Client({ connectionString: tempUrl });
    await client.connect();
    try {
      // Seed users: one with existing v2 profile row (must NOT be overwritten), one without profile row + SMS-only legacy flags
      await client.query(`
        INSERT INTO "User" (id, email, phone, role, "notificationChannel", "emailNotifications", "smsNotifications")
        VALUES
          ('u-v2', 'v2@example.test', '+15550000001', 'HOST', 'BOTH', true, true),
          ('u-missing', 'missing@example.test', '+15550000002', 'HOST', 'SMS', false, true)
      `);
      await client.query(`
        INSERT INTO "NotificationSettings" (id, "userId", channels, "blockedChannels")
        VALUES ('profile:u-v2', 'u-v2', ARRAY['sms']::text[], ARRAY[]::text[])
      `);

      // Seed events for all 4 (hostAlertEmail, hostAlertSms) combinations
      await client.query(`
        INSERT INTO "Event" (id, slug, title, "startAt", "hostId", status, visibility, "hostAlertEmail", "hostAlertSms", "updatedAt")
        VALUES
          ('e-tt', 'e-tt', 'TT', '2099-01-01', 'u-v2', 'PUBLISHED', 'PUBLIC', true, true, NOW()),
          ('e-tf', 'e-tf', 'TF', '2099-01-01', 'u-v2', 'PUBLISHED', 'PUBLIC', true, false, NOW()),
          ('e-ft', 'e-ft', 'FT', '2099-01-01', 'u-v2', 'PUBLISHED', 'PUBLIC', false, true, NOW()),
          ('e-ff', 'e-ff', 'FF', '2099-01-01', 'u-v2', 'PUBLISHED', 'PUBLIC', false, false, NOW())
      `);
      // Existing v2 organizer row on e-tt must take precedence (preserved as ['sms'])
      await client.query(`
        INSERT INTO "NotificationSettings" (id, "userId", "eventId", "legacyChannels")
        VALUES ('organizer:e-tt:u-v2', 'u-v2', 'e-tt', ARRAY['sms']::text[])
      `);
      // Add EventCoHost on e-ft without organizer row (must be seeded as ['sms'])
      await client.query(
        `INSERT INTO "EventCoHost" (id, "eventId", "userId") VALUES ('ch-1', 'e-ft', 'u-missing')`
      );

      // Seed EventReminderSettings + SentReminder (unconsumed schedule row must get consumedAt preserved)
      await client.query(`
        INSERT INTO "EventReminderSettings" (id, "eventId", "emailDayBefore", "smsDayBefore", "nudgeUnresponded", "emailWeekBefore")
        VALUES ('rs-1', 'e-tt', true, false, true, true)
      `);
      await client.query(`
        INSERT INTO "NotificationSchedule" (id, "eventId", kind, "hoursBefore", "consumedAt")
        VALUES ('sched-day', 'e-tt', 'reminder', 24, NULL)
      `);
      await client.query(`
        INSERT INTO "SentReminder" (id, "eventId", type, "sentAt")
        VALUES ('sr-1', 'e-tt', 'email_day', '2026-12-01T12:00:00Z'), ('sr-2', 'e-tt', 'email_week', '2026-11-25T12:00:00Z')
      `);

      // Execute v3 upgrade migration SQL
      const migrationSql = fs.readFileSync(
        path.join(
          process.cwd(),
          "prisma",
          "postgres-migrations",
          UPGRADE_MIGRATION,
          "migration.sql"
        ),
        "utf8"
      );
      await client.query(migrationSql);

      // Verify Event.hostAlertsEnabled across all 4 combinations
      const events = await client.query(`SELECT id, "hostAlertsEnabled" FROM "Event" ORDER BY id`);
      expect(events.rows).toEqual([
        { id: "e-ff", hostAlertsEnabled: false },
        { id: "e-ft", hostAlertsEnabled: true },
        { id: "e-tf", hostAlertsEnabled: true },
        { id: "e-tt", hostAlertsEnabled: true },
      ]);

      // Verify organizer rows: e-tt kept v2 ['sms'], e-tf seeded ['email'], e-ft seeded ['sms'] for host+cohost, e-ff has no row
      const orgRows = await client.query(
        `SELECT id, "legacyChannels" FROM "NotificationSettings" WHERE id LIKE 'organizer:%' ORDER BY id`
      );
      expect(orgRows.rows).toEqual([
        { id: "organizer:e-ft:u-missing", legacyChannels: ["sms"] },
        { id: "organizer:e-ft:u-v2", legacyChannels: ["sms"] },
        { id: "organizer:e-tf:u-v2", legacyChannels: ["email"] },
        { id: "organizer:e-tt:u-v2", legacyChannels: ["sms"] },
      ]);

      // Verify profile:u-v2 was untouched and profile:u-missing was backfilled with category preferences
      const profiles = await client.query(
        `SELECT id, channels FROM "NotificationSettings" WHERE id LIKE 'profile:%' ORDER BY id`
      );
      expect(profiles.rows).toEqual([
        { id: "profile:u-missing", channels: ["email", "sms"] },
        { id: "profile:u-v2", channels: ["sms"] },
      ]);
      const missingCats = await client.query(
        `SELECT category, channels FROM "NotificationCategoryPreference" WHERE "settingsId" = 'profile:u-missing' ORDER BY category`
      );
      expect(missingCats.rows).toEqual([
        { category: "reminders", channels: ["sms"] },
        { category: "updates", channels: ["sms"] },
      ]);

      // Verify NotificationSchedule backfill and SentReminder consumedAt preservation
      const scheds = await client.query(
        `SELECT kind, "hoursBefore", "consumedAt" IS NOT NULL AS consumed FROM "NotificationSchedule" WHERE "eventId" = 'e-tt' ORDER BY kind, "hoursBefore"`
      );
      expect(scheds.rows).toEqual([
        { kind: "nudge", hoursBefore: 72, consumed: false },
        { kind: "reminder", hoursBefore: 24, consumed: false },
        { kind: "reminder", hoursBefore: 168, consumed: true },
      ]);

      // Verify legacy tables & columns are gone
      const droppedTables = await client.query(
        `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_name IN ('EventReminderSettings', 'SentReminder')`,
        [schemaName]
      );
      expect(droppedTables.rows).toEqual([]);
      const droppedCols = await client.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND column_name IN ('hostAlertEmail', 'hostAlertSms', 'emailNotifications', 'smsNotifications', 'notificationChannel')`,
        [schemaName]
      );
      expect(droppedCols.rows).toEqual([]);
    } finally {
      await client.end();
    }
  });

  // Root cause (#1059): backfill skipped offsets above 8760 but the drop
  // invariant still required them. Capping before grouping can also merge
  // a sent legacy reminder into an existing, unconsumed v2 occurrence.
  it("caps legacy email and SMS intervals and preserves occurrence state (#1059)", async () => {
    const { tempUrl } = await createFloorSchema();
    const client = new Client({ connectionString: tempUrl });
    await client.connect();
    try {
      await client.query(
        fs.readFileSync("scripts/upgrade-rehearsal/legacy-reminder-cap.sql", "utf8")
      );
      const existing = (await client.query(`SELECT * FROM "NotificationSchedule" ORDER BY id`))
        .rows;

      await client.query(
        fs.readFileSync(`prisma/postgres-migrations/${UPGRADE_MIGRATION}/migration.sql`, "utf8")
      );

      const schedules = (
        await client.query(`
          SELECT "eventId", kind, "hoursBefore", "legacyChannels", "recipientRouting",
            "consumedAt" IS NOT NULL AS consumed
          FROM "NotificationSchedule"
          ORDER BY "eventId"
        `)
      ).rows;
      expect(schedules).toEqual(
        [
          { fixture: "at-limit", channels: ["email"], consumed: false },
          { fixture: "elapsed", channels: ["email"], consumed: true },
          { fixture: "email-over", channels: ["email"], consumed: true },
          { fixture: "existing-consumed", channels: ["email"], consumed: true },
          { fixture: "existing-future", channels: [], consumed: false, recipientRouting: true },
          { fixture: "existing-sent", channels: ["email", "sms"], consumed: true },
          { fixture: "merged", channels: ["email", "sms"], consumed: false },
          { fixture: "merged-sent", channels: ["email", "sms"], consumed: true },
          { fixture: "sms-over", channels: ["sms"], consumed: false },
        ].map(({ fixture, channels, consumed, recipientRouting = false }) => ({
          eventId: `reminder-cap-${fixture}`,
          kind: "reminder",
          hoursBefore: 8760,
          legacyChannels: channels,
          recipientRouting,
          consumed,
        }))
      );

      const preserved = (
        await client.query(
          `SELECT * FROM "NotificationSchedule" WHERE id LIKE 'cap-existing-%' ORDER BY id`
        )
      ).rows;
      expect(preserved).toEqual(
        existing.map((row) =>
          row.id === "cap-existing-sent" ? { ...row, consumedAt: expect.any(Date) } : row
        )
      );
    } finally {
      await client.end();
    }
  });

  it("maintains runtime route equivalence across all 4 legacy organizer combinations, personal Apprise overrides, revoked bindings, disabled channels, and newly added organizers", async () => {
    const host = await db.user.create({
      data: {
        id: "host-eq",
        email: "host-eq@example.test",
        phone: "+15551110001",
        role: "HOST",
        activatedAt: new Date(),
      },
    });
    const newCohost = await db.user.create({
      data: {
        id: "cohost-new",
        email: "cohost-new@example.test",
        phone: "+15551110002",
        role: "HOST",
        activatedAt: new Date(),
      },
    });

    // All 4 pre-drop organizer configurations represented post-v3 upgrade:
    // (true,true)->['email','sms'], (true,false)->['email'], (false,true)->['sms'], (false,false)->hostAlertsEnabled=false
    const combos = [
      { id: "evt-tt", enabled: true, legacyChannels: ["email", "sms"] },
      { id: "evt-tf", enabled: true, legacyChannels: ["email"] },
      { id: "evt-ft", enabled: true, legacyChannels: ["sms"] },
      { id: "evt-ff", enabled: false, legacyChannels: [] },
    ];
    for (const c of combos) {
      await db.event.create({
        data: {
          id: c.id,
          slug: c.id,
          title: c.id,
          startAt: new Date("2099-01-01"),
          hostId: host.id,
          status: "PUBLISHED",
          visibility: "PUBLIC",
          hostAlertsEnabled: c.enabled,
        },
      });
      if (c.legacyChannels.length) {
        await db.notificationSettings.create({
          data: {
            id: `organizer:${c.id}:${host.id}`,
            userId: host.id,
            eventId: c.id,
            legacyChannels: c.legacyChannels,
          },
        });
      }
    }

    // Add cohost post-upgrade to enabled events (no organizer row -> falls back to organizerEligibility: ["email"])
    // while existing migrated hosts preserve their exact pre-upgrade channels (including SMS-only evt-ft).
    await db.eventCoHost.createMany({
      data: [
        { eventId: "evt-tt", userId: newCohost.id },
        { eventId: "evt-tf", userId: newCohost.id },
        { eventId: "evt-ft", userId: newCohost.id },
        { eventId: "evt-ff", userId: newCohost.id },
      ],
    });

    const ttRecipients = await resolveHostRecipients("evt-tt", false);
    expect(Object.fromEntries(ttRecipients.map((r) => [r.id, r.destinations]))).toEqual({
      "host-eq": { email: "host-eq@example.test", sms: "+15551110001" },
      "cohost-new": { email: "cohost-new@example.test" },
    });
    const tfRecipients = await resolveHostRecipients("evt-tf", false);
    expect(Object.fromEntries(tfRecipients.map((r) => [r.id, r.destinations]))).toEqual({
      "host-eq": { email: "host-eq@example.test" },
      "cohost-new": { email: "cohost-new@example.test" },
    });
    const ftRecipients = await resolveHostRecipients("evt-ft", false);
    expect(Object.fromEntries(ftRecipients.map((r) => [r.id, r.destinations]))).toEqual({
      "host-eq": { sms: "+15551110001" },
      "cohost-new": { email: "cohost-new@example.test" },
    });
    expect(await resolveHostRecipients("evt-ff", false)).toEqual([]);

    // Personal Apprise override (CUSTOM) + disabled SMS channel + revoked binding paused state
    vi.stubEnv("APPRISE_API_URL", "http://apprise:8000");
    await db.systemConfig.upsert({
      where: { key: "push_pushover" },
      update: { value: "true" },
      create: { key: "push_pushover", value: "true" },
    });
    const pushConn = await db.notificationConnection.create({
      data: {
        id: "push-1",
        userId: host.id,
        channel: "apprise",
        providerKey: "pushover",
        endpointKind: "reviewed_provider",
        destination: encryptConfig(
          JSON.stringify({
            userId: host.id,
            provider: "pushover",
            server: "http://apprise:8000",
            urls: "pover://user@token?device=phone",
          })
        ),
        verifiedAt: new Date(),
        selected: false,
      },
    });
    await db.notificationSettings.update({
      where: { id: `organizer:evt-tf:${host.id}` },
      data: { appriseSelectionMode: "CUSTOM" },
    });
    await db.notificationBinding.create({
      data: {
        settingsId: `organizer:evt-tf:${host.id}`,
        channel: "apprise",
        connectionId: pushConn.id,
        connectionGeneration: pushConn.generation,
        verifiedAt: new Date(),
      },
    });
    await db.notificationCategoryPreference.create({
      data: {
        settingsId: `organizer:evt-tf:${host.id}`,
        category: "host_alerts",
        channels: ["email", "apprise"],
      },
    });

    const customOrg = (await resolveHostRecipients("evt-tf", false)).find((r) => r.id === host.id)!;
    expect(customOrg.destinations.apprise).toBe(`organizer:evt-tf:${host.id}`);

    // Revoked email binding shows paused in describeOrganizerRoutes
    const revokedConn = await db.notificationConnection.create({
      data: {
        userId: host.id,
        channel: "email",
        destination: "alt@example.test",
        status: "REVOKED",
        revokedAt: new Date(),
        verifiedAt: new Date(),
      },
    });
    await db.notificationBinding.create({
      data: {
        settingsId: `organizer:evt-tf:${host.id}`,
        channel: "email",
        destination: "alt@example.test",
        connectionId: revokedConn.id,
        connectionGeneration: 1,
        revokedAt: new Date(),
        verifiedAt: new Date(),
      },
    });
    const route = await describeOrganizerRoutes("evt-tf", host.id);
    expect(route?.states.email.state).toBe("paused");

    // Disabled SMS channel excludes SMS from offeredChannels & policy ceiling while preserving email routes
    vi.stubEnv("SMS_PROVIDER", "disabled");
    await db.systemConfig.upsert({
      where: { key: "sms_enabled" },
      update: { value: "false" },
      create: { key: "sms_enabled", value: "false" },
    });
    const offeredWithoutSms = await offeredChannels();
    expect(offeredWithoutSms).toContain("email");
    expect(offeredWithoutSms).not.toContain("sms");
    const rsvp = await db.rSVP.create({
      data: {
        eventId: "evt-tt",
        userId: host.id,
        guestName: "Host Guest",
        status: "GOING",
        contacts: {
          create: [
            { channel: "email", destination: "host-eq@example.test" },
            { channel: "sms", destination: "+15551110001" },
          ],
        },
      },
      select: recipientSelect,
    });
    const guestResolved = await resolveRecipients("updates", [rsvp], offeredWithoutSms, true);
    expect(guestResolved[0].destinations.email).toBe("host-eq@example.test");
    expect(guestResolved[0].policy.channels).toEqual(["email"]);
  });
});
