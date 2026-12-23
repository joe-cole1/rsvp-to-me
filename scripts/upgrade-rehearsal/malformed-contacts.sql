-- Contacts that v2.2.1 accepted when inviting but v3 cannot use for sign-in (F-02).
-- The upgrade must keep these people and their RSVPs, and create a method only
-- for the one valid phone number.
INSERT INTO "User" (id, name, email, phone, role)
VALUES
  ('typo-dots', 'Typo Dots', 'jane..doe@example.invalid', NULL, 'GUEST'),
  ('typo-accent', 'Typo Accent', 'josé@example.invalid', NULL, 'GUEST'),
  ('typo-trailing', 'Typo Trailing', 'bob.@example.invalid', NULL, 'HOST'),
  ('typo-digits', 'Typo Digits', NULL, '+1234567890123456', 'GUEST'),
  ('typo-mixed', 'Typo Mixed', 'mixed..up@example.invalid', '+15550109999', 'GUEST');

INSERT INTO "RSVP" (id, "eventId", "userId", "guestName", "guestEmail", "guestPhone", status, "editToken", "updatedAt")
SELECT 'rsvp-' || u.id, e.id, u.id, u.name, u.email, u.phone, 'GOING', 'token-' || u.id, CURRENT_TIMESTAMP
FROM "User" u
CROSS JOIN (SELECT id FROM "Event" WHERE status = 'PUBLISHED' ORDER BY id LIMIT 1) e
WHERE u.id LIKE 'typo-%';
