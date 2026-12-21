-- v3.0.0 | Stop all writers and verify a v2.2.1 backup before deployment.
-- One statement keeps the entire upgrade atomic and lets Prisma record the
-- original exception. A failed explicit BEGIN leaves Prisma in an aborted
-- transaction when it tries to record the failure.
DO $upgrade$
BEGIN
SET LOCAL lock_timeout = '15s';
DO $shape$
BEGIN
  IF to_regclass('"DeliveryDiagnostic"') IS NOT NULL OR to_regclass('"SignInMethod"') IS NOT NULL
     OR to_regclass('"RsvpContact"') IS NOT NULL THEN
    RAISE EXCEPTION 'Intermediate v3 schema detected. Restore a verified v2.2.1 backup before upgrading.';
  END IF;
END $shape$;

-- Lock existing relations in a fixed order before any data-dependent checks.
LOCK TABLE "CronLock", "Event", "EventReminderSettings", "MagicToken",
  "NotificationBinding", "NotificationChallenge", "NotificationConnection",
  "NotificationSettings", "RSVP", "RateLimit", "SentReminder", "Session", "User"
  IN ACCESS EXCLUSIVE MODE;
LOCK TABLE "EventCoHost", "NotificationCategoryPreference", "NotificationSchedule"
  IN SHARE ROW EXCLUSIVE MODE;

-- The read-only preflight runs this exact query before migrating.
DO $guard$
BEGIN
IF EXISTS (
-- identity precheck begin
WITH legacy AS (
 SELECT id, name, email, phone, lower(btrim(email)) AS mail,
 regexp_replace(phone, '[[:space:]().-]', '', 'g') AS mobile
 FROM "User" WHERE id <> 'system'
), issues AS (
 SELECT id, 'malformed_email' AS reason FROM legacy WHERE mail IS NOT NULL AND
 (length(mail)>100 OR mail !~ '^[^[:space:]@,;<>]+@[^[:space:]@,;<>]+[.][^[:space:]@,;<>]+$')
 UNION ALL SELECT id, 'malformed_sms' FROM legacy WHERE mobile IS NOT NULL AND mobile !~ '^[+]?[0-9]{7,15}$'
 UNION ALL SELECT id, 'ambiguous_email' FROM legacy WHERE mail IN (SELECT mail FROM legacy GROUP BY mail HAVING count(*)>1)
 UNION ALL SELECT id, 'ambiguous_sms' FROM legacy WHERE mobile IN (SELECT mobile FROM legacy GROUP BY mobile HAVING count(*)>1)
 UNION ALL SELECT id, 'unknown_contactless' FROM legacy WHERE email IS NULL AND phone IS NULL AND name IS DISTINCT FROM 'Deleted User'
)
SELECT id,reason FROM issues
-- identity precheck end
) THEN RAISE EXCEPTION 'Identity precheck failed. Run db:check-login-identities in a private maintenance session.'; END IF;
END $guard$;

-- PostgreSQL runtime
-- #991 / ADR 0007: PostgreSQL-only runtime (unlogged RateLimit, CronLock owner, DeliveryDiagnostic)
ALTER TABLE "RateLimit" SET UNLOGGED;

ALTER TABLE "CronLock" ADD COLUMN "owner" TEXT;

CREATE TABLE "DeliveryDiagnostic" (
    "id" TEXT NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "elapsedMs" INTEGER NOT NULL,
    "channel" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "reason" TEXT,

    CONSTRAINT "DeliveryDiagnostic_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DeliveryDiagnostic_at_idx" ON "DeliveryDiagnostic"("at" DESC);

-- UTC lease conversion
-- Convert RateLimit and CronLock timestamps to TIMESTAMPTZ(3) so non-UTC
-- PostgreSQL session TimeZone settings cannot corrupt rate-limit windows
-- or cron lease comparisons. Truncate ephemeral UNLOGGED RateLimit rows and
-- cap existing CronLock rows at one 600s lease so non-UTC pre-upgrade rows
-- cannot block callers or cron jobs for hours.

TRUNCATE TABLE "RateLimit";

ALTER TABLE "RateLimit"
  ALTER COLUMN "expireAt" TYPE TIMESTAMPTZ(3);

ALTER TABLE "CronLock"
  ALTER COLUMN "lockedAt" TYPE TIMESTAMPTZ(3)
    USING LEAST("lockedAt" AT TIME ZONE 'UTC', CURRENT_TIMESTAMP),
  ALTER COLUMN "expireAt" TYPE TIMESTAMPTZ(3)
    USING LEAST("expireAt" AT TIME ZONE 'UTC', CURRENT_TIMESTAMP + INTERVAL '600 seconds');

-- RSVP contacts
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
  ) <> '';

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
  ) <> '';

-- Invitation and authentication purposes (first used after commit)
ALTER TYPE "InviteChannel" ADD VALUE 'SIGNAL';
ALTER TYPE "InviteChannel" ADD VALUE 'WHATSAPP';
ALTER TYPE "InviteChannel" ADD VALUE 'TELEGRAM';
ALTER TYPE "MagicTokenType" ADD VALUE 'METHOD_CHANGE';
ALTER TYPE "MagicTokenType" ADD VALUE 'IDENTITY_CHECK';

-- Notification endpoints and delivery health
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
  ADD COLUMN "lastSuccessAt" TIMESTAMP(3),
  ADD COLUMN "lastFailureAt" TIMESTAMP(3),
  ADD COLUMN "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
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

-- Account sign-in methods
ALTER TABLE "User" ADD COLUMN     "activatedAt" TIMESTAMP(3),
ADD COLUMN     "deletedAt" TIMESTAMP(3);

ALTER TABLE "MagicToken" ADD COLUMN     "botId" TEXT,
ADD COLUMN     "channel" TEXT,
ADD COLUMN     "connectionGeneration" INTEGER,
ADD COLUMN     "connectionId" TEXT,
ADD COLUMN     "destination" TEXT,
ADD COLUMN     "flowId" TEXT,
ADD COLUMN     "methodId" TEXT,
ADD COLUMN     "originSessionId" TEXT,
ADD COLUMN     "usedAt" TIMESTAMP(3);

ALTER TABLE "Session" ADD COLUMN     "authenticatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "methodId" TEXT;

CREATE TABLE "SignInMethod" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'delivery',
    "service" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SignInMethod_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AccountLoginIdentity" (
    "id" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "destination" TEXT,
    "botId" TEXT,
    "connectionId" TEXT,
    "connectionGeneration" INTEGER,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "AccountLoginIdentity_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AuthFailure" (
    "key" TEXT NOT NULL,
    "failures" TIMESTAMP(3)[],
    "consecutive" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuthFailure_pkey" PRIMARY KEY ("key")
);

CREATE TABLE "AuthFlow" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "identifierHash" TEXT NOT NULL,
    "tokenId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuthFlow_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "WelcomeReference" (
    "hash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WelcomeReference_pkey" PRIMARY KEY ("hash")
);

CREATE INDEX "SignInMethod_userId_revokedAt_idx" ON "SignInMethod"("userId", "revokedAt");

CREATE INDEX "AccountLoginIdentity_channel_destination_idx" ON "AccountLoginIdentity"("channel", "destination");

CREATE INDEX "AuthFlow_expiresAt_idx" ON "AuthFlow"("expiresAt");

ALTER TABLE "SignInMethod" ADD CONSTRAINT "SignInMethod_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AccountLoginIdentity" ADD CONSTRAINT "AccountLoginIdentity_id_fkey" FOREIGN KEY ("id") REFERENCES "SignInMethod"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AccountLoginIdentity" ADD CONSTRAINT "AccountLoginIdentity_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "NotificationConnection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Session" ADD CONSTRAINT "Session_methodId_fkey" FOREIGN KEY ("methodId") REFERENCES "SignInMethod"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE UNIQUE INDEX "active_method_service" ON "SignInMethod" ("userId",service)
  WHERE "revokedAt" IS NULL AND kind='delivery';
ALTER TABLE "SignInMethod" ADD CONSTRAINT "method_kind_service" CHECK (
  (kind='delivery' AND service IN ('email','sms','signal','telegram','pushover','pushbullet','personal_telegram','barks'))
  OR (kind='passkey' AND service='passkey' AND "verifiedAt" IS NOT NULL)
  OR (kind='federated' AND service IN ('oidc:google','oidc:custom','oidc:telegram') AND "verifiedAt" IS NOT NULL)
);
CREATE UNIQUE INDEX "active_login_destination" ON "AccountLoginIdentity" (channel,destination) WHERE "revokedAt" IS NULL;
CREATE UNIQUE INDEX "active_login_connection" ON "AccountLoginIdentity" ("connectionId","connectionGeneration") WHERE "revokedAt" IS NULL;
ALTER TABLE "AccountLoginIdentity" ADD CONSTRAINT "login_service_shape" CHECK (
 (channel IN ('email','sms','signal','telegram') AND destination IS NOT NULL AND "connectionId" IS NULL AND "connectionGeneration" IS NULL AND
   ((channel='telegram' AND "botId" IS NOT NULL AND destination ~ '^[1-9][0-9]{4,19}$') OR (channel<>'telegram' AND "botId" IS NULL)))
 OR (channel IN ('pushover','pushbullet','personal_telegram','barks') AND destination IS NULL AND "botId" IS NULL AND
 "connectionGeneration" IS NOT NULL AND ("connectionId" IS NOT NULL OR "revokedAt" IS NOT NULL))
);
DELETE FROM "Session";
DELETE FROM "MagicToken";
UPDATE "User" SET "deletedAt"=CURRENT_TIMESTAMP WHERE email IS NULL AND phone IS NULL AND name='Deleted User' AND id <> 'system';

-- Provision normalized v2 identities without treating notification proof as login proof.
UPDATE "User" SET email=lower(btrim(email)),phone=regexp_replace(phone,'[[:space:]().-]','','g') WHERE id <> 'system' AND "deletedAt" IS NULL;
WITH contacts AS MATERIALIZED (
  SELECT gen_random_uuid()::text AS id, u.id AS owner, c.service, c.destination
  FROM "User" u
  CROSS JOIN LATERAL (VALUES ('email', u.email), ('sms', u.phone)) c(service, destination)
  WHERE u.id <> 'system' AND u."deletedAt" IS NULL AND c.destination IS NOT NULL
), methods AS (
  INSERT INTO "SignInMethod" (id, "userId", service)
  SELECT id, owner, service FROM contacts RETURNING id
)
INSERT INTO "AccountLoginIdentity" (id, channel, destination)
SELECT id, service, destination FROM contacts JOIN methods USING (id);

DO $$
BEGIN
 IF EXISTS(SELECT 1 FROM "SignInMethod" WHERE "verifiedAt" IS NOT NULL OR service NOT IN ('email','sms'))
 OR (SELECT count(*) FROM "AccountLoginIdentity") <> (SELECT count(email)+count(phone) FROM "User" WHERE id<>'system' AND "deletedAt" IS NULL)
 THEN RAISE EXCEPTION 'Login eligibility invariant failed'; END IF;
END $$;

-- Covers every account writer, including bulk imports and invitation transactions.
CREATE FUNCTION provision_primary_identity() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE entry record; mid text;
BEGIN
 IF NEW.id='system' OR NEW."deletedAt" IS NOT NULL THEN RETURN NEW; END IF;
 FOR entry IN SELECT * FROM (VALUES ('email',lower(btrim(NEW.email))),('sms',regexp_replace(NEW.phone,'[[:space:]().-]','','g'))) AS c(service,dest)
 LOOP
  IF entry.dest IS NULL THEN CONTINUE; END IF;
  IF EXISTS (SELECT 1 FROM "SignInMethod" WHERE "userId"=NEW.id AND service=entry.service AND "revokedAt" IS NULL) THEN CONTINUE; END IF;
  mid := gen_random_uuid()::text;
  INSERT INTO "SignInMethod"(id,"userId",service) VALUES(mid,NEW.id,entry.service);
  INSERT INTO "AccountLoginIdentity"(id,channel,destination) VALUES(mid,entry.service,entry.dest);
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER provision_login AFTER INSERT OR UPDATE OF email,phone ON "User" FOR EACH ROW EXECUTE FUNCTION provision_primary_identity();

CREATE FUNCTION retire_login_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE "AccountLoginIdentity" SET "revokedAt"=NEW."revokedAt" WHERE id=NEW.id;
 DELETE FROM "Session" WHERE "methodId"=NEW.id;
 DELETE FROM "MagicToken" WHERE "methodId"=NEW.id;
 RETURN NEW;
END $$;
CREATE TRIGGER retire_login AFTER UPDATE OF "revokedAt" ON "SignInMethod" FOR EACH ROW WHEN (NEW."revokedAt" IS NOT NULL) EXECUTE FUNCTION retire_login_delivery();

CREATE FUNCTION invalidate_connection_login() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' OR NEW.generation<>OLD.generation OR NEW.status<>'ACTIVE' OR NEW."revokedAt" IS NOT NULL THEN
  UPDATE "SignInMethod" SET "revokedAt"=CURRENT_TIMESTAMP WHERE "revokedAt" IS NULL AND id IN
   (SELECT id FROM "AccountLoginIdentity" WHERE "connectionId"=OLD.id);
  DELETE FROM "MagicToken" WHERE "connectionId"=OLD.id;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER invalidate_login BEFORE UPDATE OR DELETE ON "NotificationConnection" FOR EACH ROW EXECUTE FUNCTION invalidate_connection_login();

-- Passkeys, federation and WhatsApp
ALTER TABLE "User" ADD COLUMN "passkeyHandle" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
ADD COLUMN "passkeyOfferedAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "User_passkeyHandle_key" ON "User"("passkeyHandle");

CREATE TABLE "Passkey" (
    "id" TEXT PRIMARY KEY REFERENCES "SignInMethod"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "credentialId" TEXT NOT NULL UNIQUE,
    "publicKey" BYTEA NOT NULL,
    "counter" BIGINT NOT NULL CHECK ("counter" BETWEEN 0 AND 4294967295),
    "transports" TEXT[],
    "aaguid" TEXT NOT NULL,
    "backupEligible" BOOLEAN NOT NULL,
    "backedUp" BOOLEAN NOT NULL,
    "name" TEXT NOT NULL,
    "rpId" TEXT NOT NULL,
    "lastUsedAt" TIMESTAMP(3)
);

CREATE TABLE "FederatedIdentity" (
    "id" TEXT PRIMARY KEY REFERENCES "SignInMethod"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "provider" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "botId" TEXT,
    "lastUsedAt" TIMESTAMP(3),
    CONSTRAINT "federated_bot_binding" CHECK (("provider"='telegram') = ("botId" IS NOT NULL)),
    UNIQUE ("issuer","subject")
);

CREATE TABLE "AuthTransaction" (
    "id" TEXT PRIMARY KEY,
    "purpose" TEXT NOT NULL,
    "browserHash" TEXT NOT NULL,
    "userId" TEXT,
    "sessionId" TEXT,
    "provider" TEXT,
    "revision" TEXT,
    "data" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "AuthTransaction_expiresAt_idx" ON "AuthTransaction"("expiresAt");
CREATE INDEX "AuthTransaction_userId_idx" ON "AuthTransaction"("userId");
ALTER TABLE "User" ADD COLUMN "whatsappNumber" TEXT;

-- Administrator recovery codes
-- Administrator recovery codes saved in advance (#1050, ADR 0011).
-- Additive only: existing rows are unchanged.
CREATE TABLE "AdminRecoveryCode" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "setId" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "installation" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmedAt" TIMESTAMP(3),
    "usedAt" TIMESTAMP(3),

    CONSTRAINT "AdminRecoveryCode_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AdminRecoveryCode_hash_key" ON "AdminRecoveryCode"("hash");
CREATE INDEX "AdminRecoveryCode_userId_idx" ON "AdminRecoveryCode"("userId");

ALTER TABLE "AdminRecoveryCode" ADD CONSTRAINT "AdminRecoveryCode_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Routing, reminder history and guarded removal of legacy storage
DO $$
DECLARE
  bad_event_id TEXT;
  bad_organizer TEXT;
  bad_user_id TEXT;
  bad_noncanonical TEXT;
  bad_schedule TEXT;
BEGIN
  -- 0. Fail closed before any DDL or backfill if noncanonical NotificationSettings rows already exist.
  SELECT ns."id" INTO bad_noncanonical
  FROM "NotificationSettings" ns
  WHERE (ns."userId" IS NOT NULL AND ns."eventId" IS NULL AND ns."id" <> 'profile:' || ns."userId")
     OR (ns."userId" IS NOT NULL AND ns."eventId" IS NOT NULL AND ns."id" <> 'organizer:' || ns."eventId" || ':' || ns."userId")
     OR (ns."id" LIKE 'profile:%' AND (ns."eventId" IS NOT NULL OR ns."userId" IS NULL OR ns."id" <> 'profile:' || ns."userId"))
     OR (ns."id" LIKE 'organizer:%' AND (ns."eventId" IS NULL OR ns."userId" IS NULL OR ns."id" <> 'organizer:' || ns."eventId" || ':' || ns."userId"))
  LIMIT 1;
  IF bad_noncanonical IS NOT NULL THEN
    RAISE EXCEPTION 'v3 upgrade invariant failed: noncanonical NotificationSettings row %', bad_noncanonical;
  END IF;

  -- 1. Add and backfill unified Event.hostAlertsEnabled from legacy email/SMS toggles.
  ALTER TABLE "Event" ADD COLUMN "hostAlertsEnabled" BOOLEAN NOT NULL DEFAULT true;
  EXECUTE 'UPDATE "Event" SET "hostAlertsEnabled" = ("hostAlertEmail" OR "hostAlertSms")';

-- 2. Seed organizer:<eventId>:<userId> NotificationSettings across all 4
-- (hostAlertEmail, hostAlertSms) combinations without overwriting existing v2 rows.
INSERT INTO "NotificationSettings" ("id", "userId", "eventId", "legacyChannels")
SELECT
  'organizer:' || e."id" || ':' || audience."userId",
  audience."userId",
  e."id",
  array_remove(ARRAY[
    CASE WHEN e."hostAlertEmail" THEN 'email' END,
    CASE WHEN e."hostAlertSms" THEN 'sms' END
  ], NULL)
FROM "Event" e
CROSS JOIN LATERAL (
  SELECT e."hostId" AS "userId"
  UNION
  SELECT ch."userId" FROM "EventCoHost" ch WHERE ch."eventId" = e."id"
) audience
WHERE (e."hostAlertEmail" OR e."hostAlertSms")
ON CONFLICT DO NOTHING;

-- 3. Safety-backfill any User lacking canonical profile:<id>, never modifying existing v2 profile rows.
WITH inserted_profiles AS (
  INSERT INTO "NotificationSettings" ("id", "userId", "channels")
  SELECT 'profile:' || u."id", u."id", ARRAY['email', 'sms']
  FROM "User" u
  WHERE NOT EXISTS (
    SELECT 1 FROM "NotificationSettings" ns
    WHERE ns."id" = 'profile:' || u."id"
  )
  RETURNING "userId"
)
INSERT INTO "NotificationCategoryPreference" ("id", "settingsId", "category", "channels")
SELECT
  'legacy:' || u."id" || ':' || legacy.category,
  'profile:' || u."id",
  legacy.category,
  legacy.channels
FROM inserted_profiles ip
JOIN "User" u ON u."id" = ip."userId"
CROSS JOIN LATERAL (VALUES
  ('updates', array_remove(ARRAY[
    CASE WHEN u."notificationChannel"::text <> 'SMS' AND u."emailNotifications" THEN 'email' END,
    CASE WHEN u."notificationChannel"::text <> 'EMAIL' AND u."smsNotifications" THEN 'sms' END
  ], NULL)),
  ('reminders', array_remove(ARRAY[
    CASE WHEN u."emailNotifications" THEN 'email' END,
    CASE WHEN u."smsNotifications" THEN 'sms' END
  ], NULL))
) legacy(category, channels)
WHERE legacy.channels IS DISTINCT FROM ARRAY['email', 'sms']
ON CONFLICT DO NOTHING;

-- 4. Backfill missing reminder schedules, capping legacy custom offsets at one year.
-- A sent custom offset above the cap can collapse into an existing one-year
-- occurrence. Consume that occurrence once without replacing its v2 settings.
UPDATE "NotificationSchedule" ns
SET "consumedAt" = CURRENT_TIMESTAMP
FROM "EventReminderSettings" rs
WHERE ns."eventId" = rs."eventId"
  AND ns."kind" = 'reminder' AND ns."hoursBefore" = 8760 AND ns."consumedAt" IS NULL
  AND EXISTS (
    SELECT 1 FROM "SentReminder" s WHERE s."eventId" = rs."eventId"
      AND ((rs."emailHoursBefore" > 8760 AND s."type" = 'email_hours')
        OR (rs."smsHoursBefore" > 8760 AND s."type" = 'sms_hours'))
  );

INSERT INTO "NotificationSchedule" ("id", "eventId", "kind", "hoursBefore", "legacyChannels", "recipientRouting", "consumedAt")
SELECT
  'legacy:' || rs."eventId" || ':' || slot.kind || ':' || slot.hours,
  rs."eventId",
  slot.kind,
  slot.hours,
  array_agg(DISTINCT slot.channel ORDER BY slot.channel),
  false,
  CASE
    WHEN bool_or(EXISTS (SELECT 1 FROM "SentReminder" s WHERE s."eventId" = rs."eventId" AND s."type" = slot.marker))
      OR e."startAt" - make_interval(hours => slot.hours) <= CURRENT_TIMESTAMP
    THEN CURRENT_TIMESTAMP
  END
FROM "EventReminderSettings" rs
JOIN "Event" e ON e."id" = rs."eventId"
CROSS JOIN LATERAL (VALUES
  ('reminder', 168, 'email', rs."emailWeekBefore", 'email_week'),
  ('reminder', 24, 'email', rs."emailDayBefore", 'email_day'),
  ('reminder', LEAST(rs."emailHoursBefore", 8760), 'email', rs."emailHoursBefore" > 0, 'email_hours'),
  ('reminder', 168, 'sms', rs."smsWeekBefore", 'sms_week'),
  ('reminder', 24, 'sms', rs."smsDayBefore", 'sms_day'),
  ('reminder', LEAST(rs."smsHoursBefore", 8760), 'sms', rs."smsHoursBefore" > 0, 'sms_hours'),
  ('nudge', 72, 'email', rs."nudgeUnresponded", 'nudge_email'),
  ('nudge', 72, 'sms', rs."nudgeUnresponded", 'nudge_sms')
) slot(kind, hours, channel, enabled, marker)
WHERE slot.enabled AND slot.hours > 0
GROUP BY rs."eventId", slot.kind, slot.hours, e."startAt"
ON CONFLICT DO NOTHING;

-- A v2 schedule may have been re-armed after postponement. Apart from the
-- capped collision above, only missing slots inherit historical sent markers.

-- 5. Verify invariants inside the same atomic block immediately before any DROP.
  EXECUTE 'SELECT e."id" FROM "Event" e WHERE e."hostAlertsEnabled" IS DISTINCT FROM (e."hostAlertEmail" OR e."hostAlertSms") LIMIT 1'
    INTO bad_event_id;
  IF bad_event_id IS NOT NULL THEN
    RAISE EXCEPTION 'v3 upgrade invariant failed: Event % hostAlertsEnabled does not match legacy hostAlert flags', bad_event_id;
  END IF;

  SELECT e."id" || ':' || audience."userId" INTO bad_organizer
  FROM "Event" e
  CROSS JOIN LATERAL (
    SELECT e."hostId" AS "userId"
    UNION
    SELECT ch."userId" FROM "EventCoHost" ch WHERE ch."eventId" = e."id"
  ) audience
  WHERE (e."hostAlertEmail" OR e."hostAlertSms")
    AND NOT EXISTS (
      SELECT 1 FROM "NotificationSettings" ns
      WHERE ns."id" = 'organizer:' || e."id" || ':' || audience."userId"
        AND ns."userId" = audience."userId"
        AND ns."eventId" = e."id"
    )
  LIMIT 1;
  IF bad_organizer IS NOT NULL THEN
    RAISE EXCEPTION 'v3 upgrade invariant failed: missing organizer NotificationSettings for %', bad_organizer;
  END IF;

  SELECT u."id" INTO bad_user_id
  FROM "User" u
  WHERE NOT EXISTS (
    SELECT 1 FROM "NotificationSettings" ns
    WHERE ns."id" = 'profile:' || u."id"
      AND ns."userId" = u."id"
      AND ns."eventId" IS NULL
  )
  LIMIT 1;
  IF bad_user_id IS NOT NULL THEN
    RAISE EXCEPTION 'v3 upgrade invariant failed: missing profile NotificationSettings for user %', bad_user_id;
  END IF;

  SELECT ns."id" INTO bad_noncanonical
  FROM "NotificationSettings" ns
  WHERE (ns."userId" IS NOT NULL AND ns."eventId" IS NULL AND ns."id" <> 'profile:' || ns."userId")
     OR (ns."userId" IS NOT NULL AND ns."eventId" IS NOT NULL AND ns."id" <> 'organizer:' || ns."eventId" || ':' || ns."userId")
  LIMIT 1;
  IF bad_noncanonical IS NOT NULL THEN
    RAISE EXCEPTION 'v3 upgrade invariant failed: noncanonical NotificationSettings row %', bad_noncanonical;
  END IF;

  SELECT rs."eventId" || ':' || slot.kind || ':' || slot.hours INTO bad_schedule
  FROM "EventReminderSettings" rs
  CROSS JOIN LATERAL (VALUES
    ('reminder', 168, rs."emailWeekBefore"),
    ('reminder', 24, rs."emailDayBefore"),
    ('reminder', LEAST(rs."emailHoursBefore", 8760), rs."emailHoursBefore" > 0),
    ('reminder', 168, rs."smsWeekBefore"),
    ('reminder', 24, rs."smsDayBefore"),
    ('reminder', LEAST(rs."smsHoursBefore", 8760), rs."smsHoursBefore" > 0),
    ('nudge', 72, rs."nudgeUnresponded")
  ) slot(kind, hours, enabled)
  WHERE slot.enabled AND slot.hours > 0
    AND NOT EXISTS (
      SELECT 1 FROM "NotificationSchedule" ns
      WHERE ns."eventId" = rs."eventId"
        AND ns."kind" = slot.kind
        AND ns."hoursBefore" = slot.hours
    )
  LIMIT 1;
  IF bad_schedule IS NOT NULL THEN
    RAISE EXCEPTION 'v3 upgrade invariant failed: EventReminderSettings slot % missing from NotificationSchedule', bad_schedule;
  END IF;

  -- 6. Drop retired reminder tables, legacy host-alert and profile notification columns, and NotificationChannel enum.
  DROP TABLE "EventReminderSettings";
  DROP TABLE "SentReminder";
  ALTER TABLE "Event" DROP COLUMN "hostAlertEmail", DROP COLUMN "hostAlertSms";
  ALTER TABLE "User" DROP COLUMN "emailNotifications", DROP COLUMN "smsNotifications", DROP COLUMN "notificationChannel";
  DROP TYPE "NotificationChannel";
END $$;

END $upgrade$;
