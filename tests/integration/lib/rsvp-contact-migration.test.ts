import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const MIGRATION_SQL = readFileSync(
  "prisma/postgres-migrations/20261208160000_rsvp_contact_and_telegram_bot_id/migration.sql",
  "utf8"
);

const client = new Client({ connectionString: process.env.DATABASE_URL });
let testSchema = "";

beforeAll(async () => {
  await client.connect();
  // The migration SQL opens and commits its own atomic BEGIN; ... COMMIT; block,
  // so isolate the fixture in a temporary schema dropped in afterAll rather than
  // wrapping beforeAll..afterAll in an outer transaction.
  testSchema = `rsvp_contact_mig_${randomUUID().replaceAll("-", "")}`;
  await client.query(`CREATE SCHEMA "${testSchema}"`);
  await client.query(`SET search_path TO "${testSchema}"`);
  await client.query(`
    CREATE TABLE "RSVP" (
      "id" TEXT NOT NULL,
      "eventId" TEXT NOT NULL,
      "guestName" TEXT NOT NULL,
      "guestEmail" TEXT,
      "guestPhone" TEXT,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "RSVP_pkey" PRIMARY KEY ("id")
    );
    CREATE TABLE "NotificationConnection" (
      "id" TEXT NOT NULL,
      "userId" TEXT NOT NULL,
      "channel" TEXT NOT NULL,
      "destination" TEXT NOT NULL,
      CONSTRAINT "NotificationConnection_pkey" PRIMARY KEY ("id")
    );
    CREATE TABLE "NotificationBinding" (
      "id" TEXT NOT NULL,
      "rsvpId" TEXT,
      "channel" TEXT NOT NULL,
      "destination" TEXT NOT NULL,
      CONSTRAINT "NotificationBinding_pkey" PRIMARY KEY ("id")
    );
    CREATE TABLE "NotificationChallenge" (
      "id" TEXT NOT NULL,
      "channel" TEXT NOT NULL,
      "destination" TEXT NOT NULL,
      CONSTRAINT "NotificationChallenge_pkey" PRIMARY KEY ("id")
    );
  `);

  // Populate legacy RSVPs including mixed-case emails, tab/newline/NBSP whitespace,
  // formatted phones, blanks, and duplicate contacts on a single event (v2 compatibility case).
  await client.query(`
    INSERT INTO "RSVP" ("id", "eventId", "guestName", "guestEmail", "guestPhone") VALUES
      ('rsvp-1', 'event-1', 'Alice', '  Alice@Example.COM  ', ' +1 (555) 123-4567 '),
      ('rsvp-2', 'event-1', 'Alice Dup', 'alice@example.com', '+15551234567'),
      ('rsvp-3', 'event-1', 'Blank Only', '   ', ' - () . '),
      ('rsvp-4', 'event-2', 'Bob', NULL, '+44 20 7946 0958'),
      ('rsvp-5', 'event-2', 'TabBlank', E'\t\r\n\u00a0', E'\t\n '),
      ('rsvp-6', 'event-2', 'Carol', E'\t\u00a0Carol@Example.COM\r\n', E'\t+1\u00a0(555)\n123-4567'),
      ('rsvp-7', 'event-2', 'Victor', 'victor@example.gov', '+1' || CHR(11) || ' (555) 123-4567'),
      ('rsvp-8', 'event-2', 'Vertical Blank', CHR(11), CHR(11)),
      ('rsvp-9', 'event-2', 'Padded Victor', CHR(11) || 'victor@example.gov' || CHR(11), NULL)
  `);

  await client.query(MIGRATION_SQL);
});

afterAll(async () => {
  if (testSchema) {
    await client.query(`DROP SCHEMA IF EXISTS "${testSchema}" CASCADE`).catch(() => {});
  }
  await client.end();
});

describe("20261208160000_rsvp_contact_and_telegram_bot_id migration", () => {
  it("backfills normalized RsvpContact rows including duplicate contacts on one event while keeping v2 columns", async () => {
    const { rows } = await client.query(
      'SELECT "rsvpId", "eventId", "channel", "destination" FROM "RsvpContact" ORDER BY "rsvpId", "channel"'
    );
    expect(rows).toEqual([
      { rsvpId: "rsvp-1", eventId: "event-1", channel: "email", destination: "alice@example.com" },
      { rsvpId: "rsvp-1", eventId: "event-1", channel: "sms", destination: "+15551234567" },
      { rsvpId: "rsvp-2", eventId: "event-1", channel: "email", destination: "alice@example.com" },
      { rsvpId: "rsvp-2", eventId: "event-1", channel: "sms", destination: "+15551234567" },
      { rsvpId: "rsvp-4", eventId: "event-2", channel: "sms", destination: "+442079460958" },
      { rsvpId: "rsvp-6", eventId: "event-2", channel: "email", destination: "carol@example.com" },
      { rsvpId: "rsvp-6", eventId: "event-2", channel: "sms", destination: "+15551234567" },
      { rsvpId: "rsvp-7", eventId: "event-2", channel: "email", destination: "victor@example.gov" },
      { rsvpId: "rsvp-7", eventId: "event-2", channel: "sms", destination: "+15551234567" },
      { rsvpId: "rsvp-9", eventId: "event-2", channel: "email", destination: "victor@example.gov" },
    ]);

    const legacy = await client.query(
      'SELECT "id", "guestEmail", "guestPhone" FROM "RSVP" WHERE "id" = \'rsvp-1\''
    );
    expect(legacy.rows[0]).toEqual({
      id: "rsvp-1",
      guestEmail: "  Alice@Example.COM  ",
      guestPhone: " +1 (555) 123-4567 ",
    });
  });

  it("enforces composite FK (rsvpId, eventId), unique (rsvpId, channel), and cascades on RSVP delete", async () => {
    await expect(
      client.query(
        'INSERT INTO "RsvpContact" ("id", "rsvpId", "eventId", "channel", "destination") VALUES (\'bad-fk\', \'rsvp-1\', \'event-2\', \'telegram\', \'555666777\')'
      )
    ).rejects.toThrow(/foreign key/i);

    await expect(
      client.query(
        'INSERT INTO "RsvpContact" ("id", "rsvpId", "eventId", "channel", "destination") VALUES (\'dup-ch\', \'rsvp-1\', \'event-1\', \'email\', \'other@example.com\')'
      )
    ).rejects.toThrow(/unique/i);

    await client.query('DELETE FROM "RSVP" WHERE "id" = \'rsvp-2\'');
    const remaining = await client.query(
      'SELECT "rsvpId" FROM "RsvpContact" WHERE "rsvpId" = \'rsvp-2\''
    );
    expect(remaining.rows).toHaveLength(0);
  });

  it("adds nullable botId to NotificationConnection, NotificationBinding, and NotificationChallenge", async () => {
    const { rows } = await client.query(`
      SELECT table_name, column_name, is_nullable
      FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND column_name = 'botId'
        AND table_name IN ('NotificationConnection', 'NotificationBinding', 'NotificationChallenge')
      ORDER BY table_name
    `);
    expect(rows).toEqual([
      { table_name: "NotificationBinding", column_name: "botId", is_nullable: "YES" },
      { table_name: "NotificationChallenge", column_name: "botId", is_nullable: "YES" },
      { table_name: "NotificationConnection", column_name: "botId", is_nullable: "YES" },
    ]);
  });
  it("#995 aborts the cutover before schema changes when a mirror is stale", async () => {
    await client.query(`UPDATE "RSVP" SET "guestEmail"='drift@example.test'`);
    const sql = readFileSync(
      "prisma/postgres-migrations/20261212121000_notification_endpoints/migration.sql",
      "utf8"
    );
    try {
      await expect(client.query(sql)).rejects.toThrow(/mismatched RSVP/);
    } finally {
      await client.query("ROLLBACK");
    }
  });
});
