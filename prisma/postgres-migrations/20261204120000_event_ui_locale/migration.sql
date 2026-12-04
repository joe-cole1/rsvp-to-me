-- Per-event default UI language (#962). Null follows the installation default.
ALTER TABLE "Event" ADD COLUMN "uiLocale" TEXT;
