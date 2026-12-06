import { readFileSync } from "node:fs";
import path from "node:path";
import { db } from "./db";

/** The #982 migration that adds the RSVP foreign keys to votes and claims. */
export const RSVP_LINK_MIGRATION = "20261206120000_rsvp_linked_vote_claim_foreign_keys";

/** Run one migration file's statements in order against the test database. */
export async function runMigration(name: string) {
  const file = path.join(process.cwd(), "prisma/postgres-migrations", name, "migration.sql");
  for (const statement of readFileSync(file, "utf8")
    .replace(/--.*$/gm, "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)) {
    await db.$executeRawUnsafe(statement);
  }
}

/**
 * Put "PollVote" and "PotluckClaim" back in their v2.2.0 shape, with no RSVP
 * foreign key or "rsvpId" index, so a test can create the orphans an older
 * release left behind. Restore with `runMigration(RSVP_LINK_MIGRATION)`.
 */
export async function dropRsvpLinkConstraints() {
  for (const sql of [
    `ALTER TABLE "PollVote" DROP CONSTRAINT IF EXISTS "PollVote_rsvpId_fkey"`,
    `ALTER TABLE "PotluckClaim" DROP CONSTRAINT IF EXISTS "PotluckClaim_rsvpId_fkey"`,
    `DROP INDEX IF EXISTS "PollVote_rsvpId_idx"`,
    `DROP INDEX IF EXISTS "PotluckClaim_rsvpId_idx"`,
  ]) {
    await db.$executeRawUnsafe(sql);
  }
}
