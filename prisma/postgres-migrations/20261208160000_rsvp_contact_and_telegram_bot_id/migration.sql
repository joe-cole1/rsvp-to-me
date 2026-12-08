BEGIN;

CREATE UNIQUE INDEX "RSVP_id_eventId_key" ON "RSVP"("id", "eventId");

CREATE TABLE "RsvpContact" (
    "id" TEXT NOT NULL,
    "rsvpId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RsvpContact_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RsvpContact_rsvpId_channel_key" ON "RsvpContact"("rsvpId", "channel");
CREATE INDEX "RsvpContact_eventId_channel_destination_idx" ON "RsvpContact"("eventId", "channel", "destination");

ALTER TABLE "RsvpContact" ADD CONSTRAINT "RsvpContact_rsvpId_eventId_fkey"
  FOREIGN KEY ("rsvpId", "eventId") REFERENCES "RSVP"("id", "eventId")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "NotificationConnection" ADD COLUMN "botId" TEXT;
ALTER TABLE "NotificationBinding" ADD COLUMN "botId" TEXT;
ALTER TABLE "NotificationChallenge" ADD COLUMN "botId" TEXT;

-- Backfill RSVP.guestEmail (lower-cased and trimmed, matching linkRsvpsToUser())
INSERT INTO "RsvpContact" ("id", "rsvpId", "eventId", "channel", "destination", "createdAt")
SELECT
    'rc:email:' || "id",
    "id",
    "eventId",
    'email',
    LOWER(BTRIM("guestEmail")),
    "createdAt"
FROM "RSVP"
WHERE "guestEmail" IS NOT NULL
  AND BTRIM("guestEmail") <> ''
ON CONFLICT ("rsvpId", "channel") DO NOTHING;

-- Backfill RSVP.guestPhone (normalized matching normalizePhone())
INSERT INTO "RsvpContact" ("id", "rsvpId", "eventId", "channel", "destination", "createdAt")
SELECT
    'rc:sms:' || "id",
    "id",
    "eventId",
    'sms',
    REGEXP_REPLACE(BTRIM("guestPhone"), '[[:space:]().-]+', '', 'g'),
    "createdAt"
FROM "RSVP"
WHERE "guestPhone" IS NOT NULL
  AND REGEXP_REPLACE(BTRIM("guestPhone"), '[[:space:]().-]+', '', 'g') <> ''
ON CONFLICT ("rsvpId", "channel") DO NOTHING;

COMMIT;
