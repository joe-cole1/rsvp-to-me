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

-- Backfill RSVP.guestEmail (lower-cased and JS-\s trimmed, matching linkRsvpsToUser() / normalizeDestination())
INSERT INTO "RsvpContact" ("id", "rsvpId", "eventId", "channel", "destination", "createdAt")
SELECT
    'rc:email:' || "id",
    "id",
    "eventId",
    'email',
    LOWER(
        REGEXP_REPLACE(
            "guestEmail",
            E'^[ \t\n\r\f\u000b\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[ \t\n\r\f\u000b\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$',
            '',
            'g'
        )
    ),
    "createdAt"
FROM "RSVP"
WHERE "guestEmail" IS NOT NULL
  AND REGEXP_REPLACE(
      "guestEmail",
      E'^[ \t\n\r\f\u000b\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[ \t\n\r\f\u000b\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$',
      '',
      'g'
  ) <> ''
ON CONFLICT ("rsvpId", "channel") DO NOTHING;

-- Backfill RSVP.guestPhone (locale-independent JS-\s and punctuation stripping matching normalizePhone())
INSERT INTO "RsvpContact" ("id", "rsvpId", "eventId", "channel", "destination", "createdAt")
SELECT
    'rc:sms:' || "id",
    "id",
    "eventId",
    'sms',
    REGEXP_REPLACE(
        "guestPhone",
        E'[ \t\n\r\f\u000b\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff().-]+',
        '',
        'g'
    ),
    "createdAt"
FROM "RSVP"
WHERE "guestPhone" IS NOT NULL
  AND REGEXP_REPLACE(
      "guestPhone",
      E'[ \t\n\r\f\u000b\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff().-]+',
      '',
      'g'
  ) <> ''
ON CONFLICT ("rsvpId", "channel") DO NOTHING;

COMMIT;
