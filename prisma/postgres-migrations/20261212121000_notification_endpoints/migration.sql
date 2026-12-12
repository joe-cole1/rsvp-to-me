BEGIN;
-- The previous deployment dual-writes these columns. Refuse ambiguous upgrades.
LOCK TABLE "RSVP", "RsvpContact" IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE mismatches BIGINT;
BEGIN
  SELECT count(*) INTO mismatches FROM "RSVP" r
  CROSS JOIN LATERAL (VALUES ('email', NULLIF(LOWER(
        REGEXP_REPLACE(
            "guestEmail",
            E'^[ \t\n\r\f\u000b\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[ \t\n\r\f\u000b\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$',
            '',
            'g'
        )
    ), '')), ('sms', NULLIF(REGEXP_REPLACE(
        "guestPhone",
        E'[ \t\n\r\f\u000b\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff().-]+',
        '',
        'g'
    ), ''))) mirror(channel, value)
  LEFT JOIN "RsvpContact" c ON c."rsvpId" = r.id AND c.channel = mirror.channel
  WHERE c.destination IS DISTINCT FROM mirror.value;
  IF mismatches > 0 THEN
    RAISE EXCEPTION 'Reconcile % mismatched RSVP email/SMS contacts before cutover', mismatches;
  END IF;
END $$;

CREATE TYPE "ConnectionStatus" AS ENUM ('PENDING', 'ACTIVE', 'REVOKED');
CREATE TYPE "AppriseSelectionMode" AS ENUM ('INHERIT', 'CUSTOM');
ALTER TABLE "NotificationSettings" ADD COLUMN "appriseSelectionMode" "AppriseSelectionMode" NOT NULL DEFAULT 'INHERIT';
ALTER TABLE "NotificationConnection"
  ADD COLUMN status "ConnectionStatus" NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN "endpointKind" TEXT,
  ADD COLUMN "providerKey" TEXT,
  ADD COLUMN label TEXT,
  ADD COLUMN selected BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "expiresAt" TIMESTAMP(3),
  ALTER COLUMN "verifiedAt" DROP NOT NULL;
UPDATE "NotificationConnection" SET status = 'REVOKED' WHERE "revokedAt" IS NOT NULL;
ALTER TABLE "NotificationConnection"
  ADD CONSTRAINT "NotificationConnection_proof_check" CHECK ((status = 'PENDING') = ("verifiedAt" IS NULL)),
  ADD CONSTRAINT "NotificationConnection_revocation_check" CHECK ((status = 'REVOKED') = ("revokedAt" IS NOT NULL)),
  ADD CONSTRAINT "NotificationConnection_endpoint_check" CHECK (
    (channel <> 'apprise' AND status <> 'PENDING' AND NOT selected) OR
    (channel = 'apprise' AND "endpointKind" IS NOT NULL AND "endpointKind" IN ('reviewed_provider','admin_custom')
    AND "providerKey" IS NOT NULL AND destination LIKE 'v2:%' AND (status = 'PENDING') = ("expiresAt" IS NOT NULL)
    AND (NOT selected OR status = 'ACTIVE')));
DROP INDEX "NotificationConnection_userId_channel_key";
CREATE UNIQUE INDEX "NotificationConnection_single_unique" ON "NotificationConnection" ("userId",channel)
  WHERE channel <> 'apprise' AND status <> 'PENDING';

ALTER TABLE "NotificationBinding"
  ALTER COLUMN destination DROP NOT NULL,
  ADD CONSTRAINT "NotificationBinding_destination_check" CHECK (
    (channel = 'apprise' AND destination IS NULL AND "settingsId" IS NOT NULL AND ("connectionId" IS NOT NULL OR "revokedAt" IS NOT NULL))
    OR (channel <> 'apprise' AND destination IS NOT NULL));
DROP INDEX "NotificationBinding_settingsId_channel_key";
CREATE UNIQUE INDEX "NotificationBinding_single_unique" ON "NotificationBinding" ("settingsId",channel) WHERE channel <> 'apprise';
CREATE UNIQUE INDEX "NotificationBinding_settingsId_connectionId_key" ON "NotificationBinding" ("settingsId","connectionId");
ALTER TABLE "NotificationChallenge"
  ALTER COLUMN destination DROP NOT NULL,
  ADD COLUMN "pendingConnectionId" TEXT,
  ADD CONSTRAINT "NotificationChallenge_pendingConnectionId_fkey" FOREIGN KEY ("pendingConnectionId") REFERENCES "NotificationConnection"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "NotificationChallenge_endpoint_check" CHECK (
    (channel = 'apprise' AND destination IS NULL AND "originalDestination" IS NULL AND "userId" IS NOT NULL AND "pendingConnectionId" IS NOT NULL)
    OR (channel <> 'apprise' AND destination IS NOT NULL AND "pendingConnectionId" IS NULL));
-- Existing database-configured sidecars retain their trust boundary.
INSERT INTO "SystemConfig"(key,value)
 SELECT 'telegram_server',value FROM "SystemConfig" WHERE key='apprise_api_url'
 AND EXISTS (SELECT 1 FROM "SystemConfig" WHERE key='telegram_bot_token')
 ON CONFLICT (key) DO NOTHING;
COMMIT;
