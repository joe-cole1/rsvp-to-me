-- Reserve the ID that the one-hour backfill needs with a valid, different
-- occurrence. The migration can reach its late missing-schedule invariant.
INSERT INTO "User" (id, email, role)
VALUES ('rb-host', 'rollback-reminder@example.invalid', 'HOST');

INSERT INTO "Event" (id, slug, title, "startAt", "hostId", status, visibility, "hostAlertEmail", "updatedAt")
VALUES ('rb-evt', 'rb-evt', 'Rollback Event', CURRENT_TIMESTAMP + INTERVAL '2 years',
  'rb-host', 'PUBLISHED', 'PUBLIC', true, CURRENT_TIMESTAMP);

INSERT INTO "EventReminderSettings" (id, "eventId", "emailHoursBefore", "emailDayBefore", "nudgeUnresponded")
VALUES ('rb-rs', 'rb-evt', 1, false, false);

INSERT INTO "NotificationSchedule" (id, "eventId", "hoursBefore")
VALUES ('legacy:rb-evt:reminder:1', 'rb-evt', 2);
