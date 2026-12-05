-- Remove orphaned RSVP-linked poll votes and potluck claims (#969). Data only: no
-- table, column or index changes, so earlier images keep working on a database
-- with this migration applied.
--
-- "PollVote"."rsvpId" and "PotluckClaim"."rsvpId" have no foreign key, so deleting
-- an RSVP used to leave its votes (still counted, with the guest's name) and its
-- claims (keeping potluck slots reserved with no way to release them). The app now
-- deletes them together with the RSVP; this clears the rows left behind earlier.
-- Votes and claims without an RSVP (anonymous, signed-in or host-made) are kept.

DELETE FROM "PollVote" AS v
WHERE v."rsvpId" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "RSVP" AS r WHERE r."id" = v."rsvpId");

DELETE FROM "PotluckClaim" AS c
WHERE c."rsvpId" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "RSVP" AS r WHERE r."id" = c."rsvpId");
