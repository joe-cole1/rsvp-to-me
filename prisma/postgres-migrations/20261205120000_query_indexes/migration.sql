-- Query indexes (#954 L3). Index-only: no table or data changes, so earlier
-- images keep working on a database with this migration applied.

-- Anonymous poll-vote linking in addRSVP looks votes up by browser token.
CREATE INDEX "PollVote_voterTokenHash_idx" ON "PollVote"("voterTokenHash");

-- Answer-existence checks (question type lock) and cascade deletes by question.
CREATE INDEX "QuestionnaireAnswer_rsvpFieldId_idx" ON "QuestionnaireAnswer"("rsvpFieldId");
CREATE INDEX "RSVPAnswer_rsvpFieldId_idx" ON "RSVPAnswer"("rsvpFieldId");

-- Redundant: both unique keys on QuestionnaireSubmission start with "eventId".
DROP INDEX "QuestionnaireSubmission_eventId_idx";
