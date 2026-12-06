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
