-- Delete RSVP-linked poll votes and potluck claims with their RSVP (#982).
--
-- Until now "PollVote"."rsvpId" and "PotluckClaim"."rsvpId" had no foreign key.
-- A vote or claim could commit just after its RSVP was deleted and stay behind,
-- still counted or still holding a potluck slot. The foreign keys below make the
-- database delete them with the RSVP and refuse new rows for a deleted RSVP.
--
-- Order matters. The constraints are added NOT VALID first, which checks every
-- new row at once, so an older app instance still running during the upgrade
-- cannot add another orphan. Then the orphans left since v2.2.0 are deleted, and
-- only then are the constraints validated against the existing rows.
--
-- Rows with no RSVP (anonymous, signed-in and host votes and claims) are kept: a
-- foreign key ignores a null "rsvpId".
--
-- Rollback: the v2.2.0 image runs on a database with these constraints. To remove
-- them, see docs/admin/upgrading.md.

ALTER TABLE "PollVote" ADD CONSTRAINT "PollVote_rsvpId_fkey" FOREIGN KEY ("rsvpId") REFERENCES "RSVP"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;

ALTER TABLE "PotluckClaim" ADD CONSTRAINT "PotluckClaim_rsvpId_fkey" FOREIGN KEY ("rsvpId") REFERENCES "RSVP"("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;

DELETE FROM "PollVote" AS v
WHERE v."rsvpId" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "RSVP" AS r WHERE r."id" = v."rsvpId");

DELETE FROM "PotluckClaim" AS c
WHERE c."rsvpId" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "RSVP" AS r WHERE r."id" = c."rsvpId");

-- Deleting an RSVP looks these rows up by "rsvpId". Neither table had an index
-- that starts with it.
CREATE INDEX "PollVote_rsvpId_idx" ON "PollVote"("rsvpId");

CREATE INDEX "PotluckClaim_rsvpId_idx" ON "PotluckClaim"("rsvpId");

ALTER TABLE "PollVote" VALIDATE CONSTRAINT "PollVote_rsvpId_fkey";

ALTER TABLE "PotluckClaim" VALIDATE CONSTRAINT "PotluckClaim_rsvpId_fkey";
