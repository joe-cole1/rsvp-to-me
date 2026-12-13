BEGIN;

-- Preserve existing delivery methods, verification timestamps and sessions.
ALTER TABLE "User" ADD COLUMN "passkeyHandle" TEXT NOT NULL DEFAULT gen_random_uuid()::text,
ADD COLUMN "passkeyOfferedAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "User_passkeyHandle_key" ON "User"("passkeyHandle");

DROP INDEX "active_method_service";
CREATE UNIQUE INDEX "active_method_service" ON "SignInMethod" ("userId",service)
  WHERE "revokedAt" IS NULL AND kind='delivery';
ALTER TABLE "SignInMethod" ADD CONSTRAINT "method_kind_service" CHECK (
  (kind='delivery' AND service IN ('email','sms','signal','telegram','pushover','pushbullet','personal_telegram','barks'))
  OR (kind='passkey' AND service='passkey' AND "verifiedAt" IS NOT NULL)
  OR (kind='federated' AND service IN ('oidc:google','oidc:custom','oidc:telegram') AND "verifiedAt" IS NOT NULL)
);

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

COMMIT;
