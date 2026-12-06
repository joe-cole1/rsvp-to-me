// #969 (QC audit #951, task c42f9118): deleting an RSVP left its poll votes and
// potluck claims behind.
//
// Root cause: PollVote.rsvpId and PotluckClaim.rsvpId have no foreign key to RSVP,
// and only the bulk deleteDormantRsvps (#954) removed them. A host deleting one
// RSVP, a host declining a pending RSVP, and account deletion all deleted the RSVP
// alone. The orphaned votes still counted in poll totals and showed the guest's
// name; the orphaned claims kept their potluck slots reserved, and nobody could
// release them because unclaimPotluckItem needs the deleted RSVP's edit token.
// Account deletion also kept the votes and claims a user made signed in without
// an RSVP, each with their name. Every path now goes through one transactional
// helper (lib/rsvp-deletion.ts), and a data migration removes existing orphans.
// #982 replaced the helper with foreign keys that cascade from the RSVP.
import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "../integration/helpers/db";
import {
  dropRsvpLinkConstraints,
  RSVP_LINK_MIGRATION,
  runMigration,
} from "../integration/helpers/migrations";

const m = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("@/lib/session", () => ({ getSession: m.session, revokeUserSessions: vi.fn() }));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: vi.fn() }));
vi.mock("@/lib/notifications/service", () => ({
  notifyRsvp: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/uploads", () => ({
  releaseUpload: vi.fn().mockResolvedValue(undefined),
  releaseAccountUploads: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/activity", () => ({
  logActivity: vi.fn().mockResolvedValue(undefined),
  iconLabel: vi.fn().mockReturnValue(""),
}));

import { declineRsvp, deleteDormantRsvps, deleteRsvpAsHost } from "@/app/actions/event/rsvp";
import { performImmediateUserDeletion } from "@/lib/account-deletion";

const MIGRATION = "20261205180000_remove_orphaned_rsvp_votes_and_claims";

/**
 * One event with a poll and a potluck item, two guests (Alice is the RSVP under
 * test), each with a vote and a claim, plus rows that must survive: an anonymous
 * browser vote, a host claim without an RSVP, and a signed-in open-poll vote by
 * another user.
 */
async function fixture({ rsvpEnabled = true, aliceUserId = null as string | null } = {}) {
  const host = await db.user.create({
    data: { email: `host-${Math.random()}@example.com`, role: "HOST" },
  });
  const event = await db.event.create({
    data: {
      title: "Party",
      slug: `party-969-${Math.random().toString(36).slice(2)}`,
      hostId: host.id,
      startAt: new Date("2099-01-01"),
      status: "PUBLISHED",
      visibility: "PUBLIC",
      rsvpEnabled,
      approvalRequired: true,
    },
  });
  const poll = await db.poll.create({ data: { eventId: event.id, question: "Music?" } });
  const jazz = await db.pollOption.create({ data: { pollId: poll.id, text: "Jazz" } });
  const dish = await db.potluckItem.create({
    data: { eventId: event.id, label: "Salad", quantity: 3 },
  });
  const make = async (guestName: string, userId: string | null) => {
    const rsvp = await db.rSVP.create({
      data: { eventId: event.id, guestName, status: "GOING", userId, approved: false },
    });
    const vote = await db.pollVote.create({
      data: { pollId: poll.id, pollOptionId: jazz.id, rsvpId: rsvp.id, voterName: guestName },
    });
    const claim = await db.potluckClaim.create({
      data: { potluckItemId: dish.id, rsvpId: rsvp.id, guestName },
    });
    return { rsvp, vote, claim };
  };
  const alice = await make("Alice", aliceUserId);
  const bob = await make("Bob", null);
  const signedIn = await db.user.create({ data: { email: "dana@example.com", name: "Dana" } });
  const kept = {
    bobVote: bob.vote.id,
    bobClaim: bob.claim.id,
    anonymousVote: (
      await db.pollVote.create({
        data: {
          pollId: poll.id,
          pollOptionId: jazz.id,
          voterTokenHash: "token-hash-969",
          voterName: "Visitor",
        },
      })
    ).id,
    signedInVote: (
      await db.pollVote.create({
        data: { pollId: poll.id, pollOptionId: jazz.id, userId: signedIn.id, voterName: "Dana" },
      })
    ).id,
    hostClaim: (
      await db.potluckClaim.create({
        data: { potluckItemId: dish.id, userId: host.id, guestName: "Host" },
      })
    ).id,
  };
  m.session.mockResolvedValue({ userId: host.id, email: host.email, role: "HOST" });
  return { host, event, poll, jazz, dish, alice, bob, kept };
}

async function expectOnlyKept(kept: Awaited<ReturnType<typeof fixture>>["kept"]) {
  const votes = (await db.pollVote.findMany({ select: { id: true } })).map((v) => v.id).sort();
  const claims = (await db.potluckClaim.findMany({ select: { id: true } })).map((c) => c.id).sort();
  expect(votes).toEqual([kept.bobVote, kept.anonymousVote, kept.signedInVote].sort());
  expect(claims).toEqual([kept.bobClaim, kept.hostClaim].sort());
}

beforeEach(async () => {
  await truncateAll();
  vi.clearAllMocks();
});

describe("#969: deleting an RSVP removes its poll votes and potluck claims", () => {
  it("when a host deletes the RSVP", async () => {
    const { alice, kept } = await fixture();

    await expect(deleteRsvpAsHost(alice.rsvp.id)).resolves.toEqual({ success: true });

    expect(await db.rSVP.findUnique({ where: { id: alice.rsvp.id } })).toBeNull();
    await expectOnlyKept(kept);
  });

  it("when a host declines the pending RSVP", async () => {
    const { alice, kept } = await fixture();

    await expect(declineRsvp(alice.rsvp.id)).resolves.toEqual({ success: true });

    expect(await db.rSVP.findUnique({ where: { id: alice.rsvp.id } })).toBeNull();
    await expectOnlyKept(kept);
  });

  it("when a host erases dormant RSVPs on an info-only event", async () => {
    const { event, kept } = await fixture({ rsvpEnabled: false });

    await expect(deleteDormantRsvps(event.id)).resolves.toEqual({ success: true, count: 2 });

    // Both guests' RSVPs go, so only the rows without an RSVP remain.
    const votes = (await db.pollVote.findMany({ select: { id: true } })).map((v) => v.id).sort();
    const claims = (await db.potluckClaim.findMany({ select: { id: true } })).map((c) => c.id);
    expect(votes).toEqual([kept.anonymousVote, kept.signedInVote].sort());
    expect(claims).toEqual([kept.hostClaim]);
  });

  it("when the guest's account is deleted, with their signed-in votes and claims", async () => {
    const guest = await db.user.create({ data: { email: "alice@example.com", name: "Alice" } });
    const { poll, jazz, dish, alice, kept } = await fixture({ aliceUserId: guest.id });
    // Made signed in without an RSVP (an open poll, a co-host's claim): still Alice's name.
    await db.pollVote.create({
      data: { pollId: poll.id, pollOptionId: jazz.id, userId: guest.id, voterName: "Alice" },
    });
    await db.potluckClaim.create({
      data: { potluckItemId: dish.id, userId: guest.id, guestName: "Alice" },
    });

    await performImmediateUserDeletion(guest.id);

    expect(await db.rSVP.findUnique({ where: { id: alice.rsvp.id } })).toBeNull();
    await expectOnlyKept(kept);
    expect(await db.pollVote.count({ where: { voterName: "Alice" } })).toBe(0);
    expect(await db.potluckClaim.count({ where: { guestName: "Alice" } })).toBe(0);
  });
});

describe("#969: the migration removes votes and claims left by earlier deletions", () => {
  it("deletes only rows whose RSVP no longer exists", async () => {
    // The schema before #982, without the foreign keys that now prevent orphans.
    await dropRsvpLinkConstraints();
    try {
      const { alice, kept } = await fixture();
      // An RSVP deleted the old way, leaving its vote and claim behind.
      await db.rSVP.delete({ where: { id: alice.rsvp.id } });
      expect(await db.pollVote.count({ where: { rsvpId: alice.rsvp.id } })).toBe(1);

      await runMigration(MIGRATION);

      await expectOnlyKept(kept);
    } finally {
      await dropRsvpLinkConstraints();
      await runMigration(RSVP_LINK_MIGRATION);
    }
  });
});
