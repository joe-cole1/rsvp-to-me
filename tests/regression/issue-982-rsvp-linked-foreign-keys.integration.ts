// #982 §1 (QC audit #977, task 782f0fbb): a poll vote or potluck claim could
// outlive its RSVP.
//
// Root cause: PollVote.rsvpId and PotluckClaim.rsvpId had no foreign key. castVote
// and claimPotluckItem prove the RSVP before their write transaction, so a host
// could delete the RSVP in between. The vote or claim then committed after the
// deletion helper had already cleared the linked rows. It stayed counted, with
// the guest's name, or kept its potluck slot with no way to release it. The
// v2.2.0 migration only cleaned up the orphans that existed at the time.
//
// Fix: nullable foreign keys that delete the vote or claim with its RSVP. A write
// for an RSVP that is already gone is refused and reported as "RSVP required". A
// migration deletes the orphans made since v2.2.0 and keeps rows with no RSVP.
import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "../integration/helpers/db";
import { holdTransaction, waitForLockWaiters } from "../integration/helpers/concurrency";
import {
  dropRsvpLinkConstraints,
  RSVP_LINK_MIGRATION,
  runMigration,
} from "../integration/helpers/migrations";

const m = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("@/lib/session", () => ({ getSession: m.session, revokeUserSessions: vi.fn() }));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: vi.fn() }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: vi.fn().mockResolvedValue({ success: true }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: () => undefined, set: vi.fn(), delete: vi.fn() })),
  headers: vi.fn(async () => new Headers()),
}));
vi.mock("@/lib/activity", () => ({
  logActivity: vi.fn().mockResolvedValue(undefined),
  iconLabel: vi.fn().mockReturnValue(""),
}));

import { castVote } from "@/app/actions/event/polls";
import { claimPotluckItem } from "@/app/actions/event/potluck";
import { deleteRsvpAsHost } from "@/app/actions/event/rsvp";

async function fixture() {
  const host = await db.user.create({
    data: { email: `host-${Math.random()}@example.com`, role: "HOST" },
  });
  const event = await db.event.create({
    data: {
      title: "Party",
      slug: `party-982-${Math.random().toString(36).slice(2)}`,
      hostId: host.id,
      startAt: new Date("2099-01-01"),
      status: "PUBLISHED",
      visibility: "PUBLIC",
    },
  });
  const poll = await db.poll.create({ data: { eventId: event.id, question: "Music?" } });
  const jazz = await db.pollOption.create({ data: { pollId: poll.id, text: "Jazz" } });
  const dish = await db.potluckItem.create({
    data: { eventId: event.id, label: "Salad", quantity: 3 },
  });
  const rsvp = await db.rSVP.create({
    data: { eventId: event.id, guestName: "Alice", status: "GOING" },
  });
  return { host, event, poll, jazz, dish, rsvp };
}

const asHost = (host: { id: string; email: string | null }) =>
  m.session.mockResolvedValue({ userId: host.id, email: host.email, role: "HOST" });

beforeEach(async () => {
  await truncateAll();
  vi.clearAllMocks();
  m.session.mockResolvedValue(null);
});

describe("#982 §1: votes and claims cannot outlive their RSVP", () => {
  it("deletes a vote and a claim that were still being written when the RSVP was deleted", async () => {
    const { host, poll, jazz, dish, rsvp } = await fixture();
    // An uncommitted vote and claim for Alice's RSVP.
    const writer = await holdTransaction(
      `WITH vote AS (
         INSERT INTO "PollVote" ("id", "pollId", "pollOptionId", "rsvpId", "voterName")
         VALUES ('vote-982', $1, $2, $3, 'Alice')
       )
       INSERT INTO "PotluckClaim" ("id", "potluckItemId", "rsvpId", "guestName")
       VALUES ('claim-982', $4, $3, 'Alice')`,
      [poll.id, jazz.id, rsvp.id, dish.id]
    );
    asHost(host);

    const deletion = deleteRsvpAsHost(rsvp.id);
    await waitForLockWaiters(); // The delete waits for the write to finish.
    await writer.release();

    await expect(deletion).resolves.toEqual({ success: true });
    expect(await db.pollVote.count()).toBe(0);
    expect(await db.potluckClaim.count()).toBe(0);
  });

  it("refuses a vote whose RSVP was deleted after it was checked", async () => {
    const { poll, jazz, rsvp } = await fixture();
    // castVote checks the RSVP, then waits here for the poll's row lock.
    const pollLock = await holdTransaction(`SELECT id FROM "Poll" WHERE id = $1 FOR UPDATE`, [
      poll.id,
    ]);

    const vote = castVote(poll.id, jazz.id, "Alice", true, rsvp.editToken);
    await waitForLockWaiters();
    await db.rSVP.delete({ where: { id: rsvp.id } });
    await pollLock.release();

    await expect(vote).rejects.toThrow("a valid approved RSVP is required to vote");
    expect(await db.pollVote.count()).toBe(0);
  });

  it("refuses a claim whose RSVP was deleted after it was checked", async () => {
    const { dish, rsvp } = await fixture();
    const itemLock = await holdTransaction(
      `SELECT id FROM "PotluckItem" WHERE id = $1 FOR UPDATE`,
      [dish.id]
    );

    const claim = claimPotluckItem(dish.id, "Alice", 1, rsvp.editToken);
    await waitForLockWaiters();
    await db.rSVP.delete({ where: { id: rsvp.id } });
    await itemLock.release();

    await expect(claim).resolves.toEqual({
      success: false,
      error: "A valid approved RSVP is required to claim items.",
    });
    expect(await db.potluckClaim.count()).toBe(0);
  });
});

describe("#982 §1: the migration removes new orphans and adds the foreign keys", () => {
  it("deletes votes and claims whose RSVP is gone and keeps rows with no RSVP", async () => {
    await dropRsvpLinkConstraints();
    try {
      const { host, poll, jazz, dish, rsvp } = await fixture();
      const gone = await db.rSVP.create({
        data: { eventId: rsvp.eventId, guestName: "Bob", status: "GOING" },
      });
      const signedIn = await db.user.create({ data: { email: "dana@example.com" } });
      const keptVotes = [
        { pollId: poll.id, pollOptionId: jazz.id, rsvpId: rsvp.id, voterName: "Alice" },
        { pollId: poll.id, pollOptionId: jazz.id, voterTokenHash: "anon", voterName: "Visitor" },
        { pollId: poll.id, pollOptionId: jazz.id, userId: signedIn.id, voterName: "Dana" },
      ];
      const keptClaims = [
        { potluckItemId: dish.id, rsvpId: rsvp.id, guestName: "Alice" },
        { potluckItemId: dish.id, userId: host.id, guestName: "Host" },
      ];
      const kept = {
        votes: await Promise.all(keptVotes.map((data) => db.pollVote.create({ data }))),
        claims: await Promise.all(keptClaims.map((data) => db.potluckClaim.create({ data }))),
      };
      // Bob's vote and claim committed after his RSVP was deleted (no foreign key).
      await db.pollVote.create({
        data: { pollId: poll.id, pollOptionId: jazz.id, rsvpId: gone.id, voterName: "Bob" },
      });
      await db.potluckClaim.create({
        data: { potluckItemId: dish.id, rsvpId: gone.id, guestName: "Bob" },
      });
      await db.rSVP.delete({ where: { id: gone.id } });

      await runMigration(RSVP_LINK_MIGRATION);

      const ids = (rows: { id: string }[]) => rows.map((row) => row.id).sort();
      expect(ids(await db.pollVote.findMany())).toEqual(ids(kept.votes));
      expect(ids(await db.potluckClaim.findMany())).toEqual(ids(kept.claims));
      const constraints = await db.$queryRaw<
        { conname: string; convalidated: boolean; confdeltype: string }[]
      >`SELECT conname::text, convalidated, confdeltype::text FROM pg_constraint
        WHERE conname IN ('PollVote_rsvpId_fkey', 'PotluckClaim_rsvpId_fkey') ORDER BY conname`;
      expect(constraints).toEqual([
        { conname: "PollVote_rsvpId_fkey", convalidated: true, confdeltype: "c" },
        { conname: "PotluckClaim_rsvpId_fkey", convalidated: true, confdeltype: "c" },
      ]);
      const indexes = await db.$queryRaw<{ indexname: string }[]>`
        SELECT indexname::text FROM pg_indexes
        WHERE indexname IN ('PollVote_rsvpId_idx', 'PotluckClaim_rsvpId_idx') ORDER BY indexname`;
      expect(indexes.map((row) => row.indexname)).toEqual([
        "PollVote_rsvpId_idx",
        "PotluckClaim_rsvpId_idx",
      ]);

      // Deleting Alice's RSVP now takes her vote and claim with it.
      await db.rSVP.delete({ where: { id: rsvp.id } });
      expect(await db.pollVote.count({ where: { rsvpId: { not: null } } })).toBe(0);
      expect(await db.potluckClaim.count({ where: { rsvpId: { not: null } } })).toBe(0);
      expect(await db.pollVote.count()).toBe(2);
      expect(await db.potluckClaim.count()).toBe(1);
    } finally {
      // Leave the schema as every other test expects it.
      await dropRsvpLinkConstraints();
      await runMigration(RSVP_LINK_MIGRATION);
    }
  });
});
