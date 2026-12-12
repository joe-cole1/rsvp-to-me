BEGIN;
LOCK TABLE "User" IN SHARE ROW EXCLUSIVE MODE;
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

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "activatedAt" TIMESTAMP(3),
ADD COLUMN     "deletedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "MagicToken" ADD COLUMN     "botId" TEXT,
ADD COLUMN     "channel" TEXT,
ADD COLUMN     "connectionGeneration" INTEGER,
ADD COLUMN     "connectionId" TEXT,
ADD COLUMN     "destination" TEXT,
ADD COLUMN     "flowId" TEXT,
ADD COLUMN     "methodId" TEXT,
ADD COLUMN     "originSessionId" TEXT,
ADD COLUMN     "usedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Session" ADD COLUMN     "authenticatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "methodId" TEXT;

-- CreateTable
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

-- CreateTable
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

-- CreateTable
CREATE TABLE "AuthFailure" (
    "key" TEXT NOT NULL,
    "failures" TIMESTAMP(3)[],
    "consecutive" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuthFailure_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "AuthFlow" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "identifierHash" TEXT NOT NULL,
    "tokenId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuthFlow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WelcomeReference" (
    "hash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WelcomeReference_pkey" PRIMARY KEY ("hash")
);

-- CreateIndex
CREATE INDEX "SignInMethod_userId_revokedAt_idx" ON "SignInMethod"("userId", "revokedAt");

-- CreateIndex
CREATE INDEX "AccountLoginIdentity_channel_destination_idx" ON "AccountLoginIdentity"("channel", "destination");

-- CreateIndex
CREATE INDEX "AuthFlow_expiresAt_idx" ON "AuthFlow"("expiresAt");

-- AddForeignKey
ALTER TABLE "SignInMethod" ADD CONSTRAINT "SignInMethod_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountLoginIdentity" ADD CONSTRAINT "AccountLoginIdentity_id_fkey" FOREIGN KEY ("id") REFERENCES "SignInMethod"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountLoginIdentity" ADD CONSTRAINT "AccountLoginIdentity_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "NotificationConnection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_methodId_fkey" FOREIGN KEY ("methodId") REFERENCES "SignInMethod"("id") ON DELETE CASCADE ON UPDATE CASCADE;



CREATE UNIQUE INDEX "active_method_service" ON "SignInMethod" ("userId",service) WHERE "revokedAt" IS NULL;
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
UPDATE "User" SET email=lower(btrim(email)),phone=regexp_replace(phone,'[[:space:]().-]','','g') WHERE id <> 'system' AND "deletedAt" IS NULL;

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

DO $$
BEGIN
 IF EXISTS(SELECT 1 FROM "SignInMethod" WHERE "verifiedAt" IS NOT NULL OR service NOT IN ('email','sms'))
 OR (SELECT count(*) FROM "AccountLoginIdentity") <> (SELECT count(email)+count(phone) FROM "User" WHERE id<>'system' AND "deletedAt" IS NULL)
 THEN RAISE EXCEPTION 'Login eligibility invariant failed'; END IF;
END $$;
COMMIT;
