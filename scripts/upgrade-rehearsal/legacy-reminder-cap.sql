-- Recreate historical rows that the v2.2.1 schedule editor cannot produce.
INSERT INTO "User" (id, name, email, role)
VALUES ('reminder-cap-host', 'Reminder Rehearsal Host', 'reminder-cap@example.invalid', 'HOST');

INSERT INTO "Event" (id, slug, title, "startAt", "hostId", status, visibility, "updatedAt")
SELECT 'reminder-cap-' || fixture, 'reminder-cap-' || fixture, 'Legacy reminder ' || fixture,
  CURRENT_TIMESTAMP + lead_time, 'reminder-cap-host', 'PUBLISHED', 'PUBLIC', CURRENT_TIMESTAMP
FROM (VALUES
  ('at-limit', INTERVAL '2 years'),
  ('email-over', INTERVAL '2 years'),
  ('sms-over', INTERVAL '2 years'),
  ('merged', INTERVAL '2 years'),
  ('merged-sent', INTERVAL '2 years'),
  ('existing-sent', INTERVAL '2 years'),
  ('existing-future', INTERVAL '2 years'),
  ('existing-consumed', INTERVAL '2 years'),
  ('elapsed', INTERVAL '180 days')
) cases(fixture, lead_time);

INSERT INTO "EventReminderSettings"
  (id, "eventId", "emailHoursBefore", "smsHoursBefore", "emailDayBefore", "nudgeUnresponded")
SELECT 'cap-' || fixture, 'reminder-cap-' || fixture, email_hours, sms_hours, false, false
FROM (VALUES
  ('at-limit', 8760, -1),
  ('email-over', 8761, 0),
  ('sms-over', 0, 9999),
  ('merged', 9999, 8761),
  ('merged-sent', 8760, 9999),
  ('existing-sent', 8760, 9999),
  ('existing-future', 9999, 8760),
  ('existing-consumed', 9999, 8760),
  ('elapsed', 8761, 0)
) cases(fixture, email_hours, sms_hours);

INSERT INTO "SentReminder" (id, "eventId", type)
VALUES
  ('cap-email-sent', 'reminder-cap-email-over', 'email_hours'),
  ('cap-merged-sent', 'reminder-cap-merged-sent', 'sms_hours'),
  ('cap-existing-sent', 'reminder-cap-existing-sent', 'sms_hours'),
  ('cap-existing-rearmed', 'reminder-cap-existing-future', 'sms_hours'),
  ('cap-existing-consumed', 'reminder-cap-existing-consumed', 'email_hours');

INSERT INTO "NotificationSchedule"
  (id, "eventId", "hoursBefore", "legacyChannels", "recipientRouting", enabled, "consumedAt")
VALUES
  ('cap-existing-sent', 'reminder-cap-existing-sent', 8760, ARRAY['email', 'sms'], false, true, NULL),
  ('cap-existing-future', 'reminder-cap-existing-future', 8760, ARRAY[]::TEXT[], true, true, NULL),
  ('cap-existing-consumed', 'reminder-cap-existing-consumed', 8760, ARRAY['email'], false, false, '2026-12-01 12:00:00');
