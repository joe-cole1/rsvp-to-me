BEGIN;

ALTER TABLE "User" ADD COLUMN "whatsappNumber" TEXT;

-- Preserve existing Phase 4/5B personal push host alerts when 'apprise' moves
-- into NotificationCategoryPreference. Never enable 'apprise' for guest
-- categories (updates, reminders, confirmations) or unselected endpoints.
INSERT INTO "NotificationSettings" ("id", "userId", "channels", "blockedChannels", "legacyChannels", "revision", "appriseSelectionMode")
SELECT
  'profile:' || u.id,
  u.id,
  CASE u."notificationChannel"
    WHEN 'EMAIL' THEN ARRAY['email']::TEXT[]
    WHEN 'SMS' THEN ARRAY['sms']::TEXT[]
    ELSE ARRAY['email', 'sms']::TEXT[]
  END,
  ARRAY_REMOVE(ARRAY[
    CASE WHEN NOT u."emailNotifications" THEN 'email' END,
    CASE WHEN NOT u."smsNotifications" THEN 'sms' END
  ], NULL),
  ARRAY[]::TEXT[],
  0,
  'INHERIT'::"AppriseSelectionMode"
FROM "User" u
WHERE u.id <> 'system'
  AND u."deletedAt" IS NULL
  AND EXISTS (
    SELECT 1 FROM "NotificationConnection" nc
    WHERE nc."userId" = u.id
      AND nc.channel = 'apprise'
      AND nc.status = 'ACTIVE'
      AND nc."revokedAt" IS NULL
      AND nc.selected = true
  )
ON CONFLICT ("id") DO NOTHING;

-- Update existing profile host_alerts rows for users with selected active Apprise endpoints.
UPDATE "NotificationCategoryPreference" ncp
SET channels = array_append(ncp.channels, 'apprise')
FROM "NotificationSettings" ns
WHERE ncp."settingsId" = ns.id
  AND ns.id LIKE 'profile:%'
  AND ncp.category = 'host_alerts'
  AND NOT ('apprise' = ANY(ncp.channels))
  AND EXISTS (
    SELECT 1 FROM "NotificationConnection" nc
    WHERE nc."userId" = ns."userId"
      AND nc.channel = 'apprise'
      AND nc.status = 'ACTIVE'
      AND nc."revokedAt" IS NULL
      AND nc.selected = true
  );

-- Insert profile host_alerts rows for users with selected active Apprise endpoints who had no host_alerts override.
INSERT INTO "NotificationCategoryPreference" ("id", "settingsId", "category", "channels")
SELECT
  gen_random_uuid()::text,
  ns.id,
  'host_alerts',
  array_append(ns.channels, 'apprise')
FROM "NotificationSettings" ns
WHERE ns.id LIKE 'profile:%'
  AND EXISTS (
    SELECT 1 FROM "NotificationConnection" nc
    WHERE nc."userId" = ns."userId"
      AND nc.channel = 'apprise'
      AND nc.status = 'ACTIVE'
      AND nc."revokedAt" IS NULL
      AND nc.selected = true
  )
  AND NOT EXISTS (
    SELECT 1 FROM "NotificationCategoryPreference" ncp
    WHERE ncp."settingsId" = ns.id AND ncp.category = 'host_alerts'
  );

-- Update existing organizer host_alerts overrides when the organizer uses CUSTOM active Apprise bindings
-- or INHERIT with selected active Apprise endpoints.
UPDATE "NotificationCategoryPreference" ncp
SET channels = array_append(ncp.channels, 'apprise')
FROM "NotificationSettings" ns
WHERE ncp."settingsId" = ns.id
  AND ns.id LIKE 'organizer:%'
  AND ncp.category = 'host_alerts'
  AND NOT ('apprise' = ANY(ncp.channels))
  AND (
    (
      ns."appriseSelectionMode" = 'CUSTOM'
      AND EXISTS (
        SELECT 1 FROM "NotificationBinding" nb
        JOIN "NotificationConnection" nc ON nc.id = nb."connectionId"
        WHERE nb."settingsId" = ns.id
          AND nb.channel = 'apprise'
          AND nb."revokedAt" IS NULL
          AND nc.status = 'ACTIVE'
          AND nc."revokedAt" IS NULL
          AND nc.generation = nb."connectionGeneration"
      )
    )
    OR (
      ns."appriseSelectionMode" = 'INHERIT'
      AND EXISTS (
        SELECT 1 FROM "NotificationConnection" nc
        WHERE nc."userId" = ns."userId"
          AND nc.channel = 'apprise'
          AND nc.status = 'ACTIVE'
          AND nc."revokedAt" IS NULL
          AND nc.selected = true
      )
    )
  );

-- Insert organizer host_alerts rows for CUSTOM Apprise organizers who had no explicit host_alerts override,
-- preserving their profile baseline plus 'apprise'.
INSERT INTO "NotificationCategoryPreference" ("id", "settingsId", "category", "channels")
SELECT
  gen_random_uuid()::text,
  ns.id,
  'host_alerts',
  ARRAY(
    SELECT DISTINCT ch
    FROM unnest(
      COALESCE(
        (
          SELECT pcp.channels
          FROM "NotificationCategoryPreference" pcp
          WHERE pcp."settingsId" = 'profile:' || ns."userId"
            AND pcp.category = 'host_alerts'
        ),
        (
          SELECT pns.channels
          FROM "NotificationSettings" pns
          WHERE pns.id = 'profile:' || ns."userId"
        ),
        (
          SELECT CASE u."notificationChannel"
            WHEN 'EMAIL' THEN ARRAY['email']::TEXT[]
            WHEN 'SMS' THEN ARRAY['sms']::TEXT[]
            ELSE ARRAY['email', 'sms']::TEXT[]
          END
          FROM "User" u WHERE u.id = ns."userId"
        ),
        ARRAY[]::TEXT[]
      ) || ARRAY['apprise']::TEXT[]
    ) AS ch
  )
FROM "NotificationSettings" ns
WHERE ns.id LIKE 'organizer:%'
  AND ns."appriseSelectionMode" = 'CUSTOM'
  AND EXISTS (
    SELECT 1 FROM "NotificationBinding" nb
    JOIN "NotificationConnection" nc ON nc.id = nb."connectionId"
    WHERE nb."settingsId" = ns.id
      AND nb.channel = 'apprise'
      AND nb."revokedAt" IS NULL
      AND nc.status = 'ACTIVE'
      AND nc."revokedAt" IS NULL
      AND nc.generation = nb."connectionGeneration"
  )
  AND NOT EXISTS (
    SELECT 1 FROM "NotificationCategoryPreference" ncp
    WHERE ncp."settingsId" = ns.id AND ncp.category = 'host_alerts'
  );

COMMIT;
