DO $$
DECLARE
  bad_event_id TEXT;
  bad_organizer TEXT;
  bad_user_id TEXT;
  bad_noncanonical TEXT;
  bad_schedule TEXT;
  bad_sent TEXT;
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
    RAISE EXCEPTION 'Phase 7 invariant failed: noncanonical NotificationSettings row %', bad_noncanonical;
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

-- 4. Safety-backfill any EventReminderSettings / SentReminder rows missing from NotificationSchedule
-- and preserve consumedAt markers for SentReminder rows.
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
  ('reminder', rs."emailHoursBefore", 'email', rs."emailHoursBefore" > 0, 'email_hours'),
  ('reminder', 168, 'sms', rs."smsWeekBefore", 'sms_week'),
  ('reminder', 24, 'sms', rs."smsDayBefore", 'sms_day'),
  ('reminder', rs."smsHoursBefore", 'sms', rs."smsHoursBefore" > 0, 'sms_hours'),
  ('nudge', 72, 'email', rs."nudgeUnresponded", 'nudge_email'),
  ('nudge', 72, 'sms', rs."nudgeUnresponded", 'nudge_sms')
) slot(kind, hours, channel, enabled, marker)
WHERE slot.enabled AND slot.hours > 0 AND slot.hours <= 8760
GROUP BY rs."eventId", slot.kind, slot.hours, e."startAt"
ON CONFLICT DO NOTHING;

UPDATE "NotificationSchedule" ns
SET "consumedAt" = COALESCE(ns."consumedAt", sr."sentAt", CURRENT_TIMESTAMP)
FROM "SentReminder" sr
LEFT JOIN "EventReminderSettings" rs ON rs."eventId" = sr."eventId"
WHERE ns."eventId" = sr."eventId"
  AND ns."consumedAt" IS NULL
  AND (
    (sr."type" IN ('email_week', 'sms_week') AND ns."kind" = 'reminder' AND ns."hoursBefore" = 168)
    OR (sr."type" IN ('email_day', 'sms_day') AND ns."kind" = 'reminder' AND ns."hoursBefore" = 24)
    OR (sr."type" IN ('nudge_email', 'nudge_sms') AND ns."kind" = 'nudge' AND ns."hoursBefore" = 72)
    OR (sr."type" = 'email_hours' AND ns."kind" = 'reminder' AND rs."emailHoursBefore" > 0 AND ns."hoursBefore" = rs."emailHoursBefore")
    OR (sr."type" = 'sms_hours' AND ns."kind" = 'reminder' AND rs."smsHoursBefore" > 0 AND ns."hoursBefore" = rs."smsHoursBefore")
  );

-- 5. Verify invariants inside the same atomic block immediately before any DROP.
  EXECUTE 'SELECT e."id" FROM "Event" e WHERE e."hostAlertsEnabled" IS DISTINCT FROM (e."hostAlertEmail" OR e."hostAlertSms") LIMIT 1'
    INTO bad_event_id;
  IF bad_event_id IS NOT NULL THEN
    RAISE EXCEPTION 'Phase 7 invariant failed: Event % hostAlertsEnabled does not match legacy hostAlert flags', bad_event_id;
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
    RAISE EXCEPTION 'Phase 7 invariant failed: missing organizer NotificationSettings for %', bad_organizer;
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
    RAISE EXCEPTION 'Phase 7 invariant failed: missing profile NotificationSettings for user %', bad_user_id;
  END IF;

  SELECT ns."id" INTO bad_noncanonical
  FROM "NotificationSettings" ns
  WHERE (ns."userId" IS NOT NULL AND ns."eventId" IS NULL AND ns."id" <> 'profile:' || ns."userId")
     OR (ns."userId" IS NOT NULL AND ns."eventId" IS NOT NULL AND ns."id" <> 'organizer:' || ns."eventId" || ':' || ns."userId")
  LIMIT 1;
  IF bad_noncanonical IS NOT NULL THEN
    RAISE EXCEPTION 'Phase 7 invariant failed: noncanonical NotificationSettings row %', bad_noncanonical;
  END IF;

  SELECT rs."eventId" || ':' || slot.kind || ':' || slot.hours INTO bad_schedule
  FROM "EventReminderSettings" rs
  CROSS JOIN LATERAL (VALUES
    ('reminder', 168, rs."emailWeekBefore"),
    ('reminder', 24, rs."emailDayBefore"),
    ('reminder', rs."emailHoursBefore", rs."emailHoursBefore" > 0),
    ('reminder', 168, rs."smsWeekBefore"),
    ('reminder', 24, rs."smsDayBefore"),
    ('reminder', rs."smsHoursBefore", rs."smsHoursBefore" > 0),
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
    RAISE EXCEPTION 'Phase 7 invariant failed: EventReminderSettings slot % missing from NotificationSchedule', bad_schedule;
  END IF;

  SELECT sr."eventId" || ':' || sr."type" INTO bad_sent
  FROM "SentReminder" sr
  LEFT JOIN "EventReminderSettings" rs ON rs."eventId" = sr."eventId"
  WHERE EXISTS (
    SELECT 1 FROM "NotificationSchedule" ns
    WHERE ns."eventId" = sr."eventId"
      AND ns."consumedAt" IS NULL
      AND (
        (sr."type" IN ('email_week', 'sms_week') AND ns."kind" = 'reminder' AND ns."hoursBefore" = 168)
        OR (sr."type" IN ('email_day', 'sms_day') AND ns."kind" = 'reminder' AND ns."hoursBefore" = 24)
        OR (sr."type" IN ('nudge_email', 'nudge_sms') AND ns."kind" = 'nudge' AND ns."hoursBefore" = 72)
        OR (sr."type" = 'email_hours' AND ns."kind" = 'reminder' AND rs."emailHoursBefore" > 0 AND ns."hoursBefore" = rs."emailHoursBefore")
        OR (sr."type" = 'sms_hours' AND ns."kind" = 'reminder' AND rs."smsHoursBefore" > 0 AND ns."hoursBefore" = rs."smsHoursBefore")
      )
  )
  LIMIT 1;
  IF bad_sent IS NOT NULL THEN
    RAISE EXCEPTION 'Phase 7 invariant failed: SentReminder % has unconsumed NotificationSchedule', bad_sent;
  END IF;

  -- 6. Drop retired reminder tables, legacy host-alert and profile notification columns, and NotificationChannel enum.
  DROP TABLE "EventReminderSettings";
  DROP TABLE "SentReminder";
  ALTER TABLE "Event" DROP COLUMN "hostAlertEmail", DROP COLUMN "hostAlertSms";
  ALTER TABLE "User" DROP COLUMN "emailNotifications", DROP COLUMN "smsNotifications", DROP COLUMN "notificationChannel";
  DROP TYPE "NotificationChannel";
END $$;
