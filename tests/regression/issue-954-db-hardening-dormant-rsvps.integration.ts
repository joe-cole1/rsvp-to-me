// #954 (QC audit #951, task 649ae468): transaction and cleanup gaps found in the
// 2026-11-28 QC audit of v2.0 → v2.1.1.
//
// L1: submitQuestionnaireResponse found the respondent's submission, then created
// or updated it. Two submits at once both found nothing and both inserted, so
// every submit but one failed on the unique key (P2002) with a generic error. It
// is now one upsert on the unique key, which waits on the row lock instead.
//
// L2: addRSVP moved a browser's anonymous poll votes onto the new RSVP with three
// separate writes outside a transaction. When the final update failed after the
// duplicate anonymous votes were deleted, those votes were lost for good. The
// linking now runs in one transaction (lib/poll-vote-linking.ts).
//
// L5: deleteRsvpAsHost refused once Collect RSVPs was off, and the guest list
// redirects away on info-only events, so hosts could not erase leftover guest
// data without turning RSVPs back on. Deleting one RSVP now works either way, and
// deleteDormantRsvps erases them all (with their RSVP-linked poll votes and
// potluck claims, which have no foreign key) from Settings. PR #970 review: a
// claim left behind kept its potluck slot reserved with no way to release it.
import "@/tests/helpers/english-request-locale";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "../integration/helpers/db";

const m = vi.hoisted(() => ({ session: vi.fn(), cookie: vi.fn() }));
vi.mock("@/lib/session", () => ({ getSession: m.session }));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => (name === "rsvp_poll_voter" ? m.cookie() : undefined),
    set: vi.fn(),
    delete: vi.fn(),
  })),
  headers: vi.fn(async () => new Headers()),
}));
vi.mock("@/lib/clientIp", () => ({
  isTrustedIpConfigured: () => true,
  getClientIp: vi.fn().mockResolvedValue("127.0.0.1"),
}));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: vi.fn().mockResolvedValue({ success: true }) }));
vi.mock("@/lib/activity", () => ({
  logActivity: vi.fn().mockResolvedValue(undefined),
  iconLabel: vi.fn().mockReturnValue(""),
}));

import { submitQuestionnaireResponse } from "@/app/actions/event/rsvpFields";
import { deleteDormantRsvps, deleteRsvpAsHost } from "@/app/actions/event/rsvp";
import { linkAnonymousPollVotes } from "@/lib/poll-vote-linking";
import { logActivity } from "@/lib/activity";
import { hashToken } from "@/lib/hash";

const VOTER_TOKEN = "anonymous-browser-token-954";

async function seed(overrides: { rsvpEnabled?: boolean; slug?: string } = {}) {
  const host = await db.user.create({
    data: { email: `host-${Math.random()}@example.com`, role: "HOST" },
  });
  const event = await db.event.create({
    data: {
      title: "Info only",
      slug: overrides.slug ?? `info-954-${Math.random().toString(36).slice(2)}`,
      hostId: host.id,
      startAt: new Date("2099-01-01"),
      status: "PUBLISHED",
      visibility: "PUBLIC",
      rsvpEnabled: overrides.rsvpEnabled ?? false,
    },
  });
  return { host, event };
}

beforeEach(async () => {
  await truncateAll();
  vi.clearAllMocks();
  m.cookie.mockReturnValue(undefined);
});

describe("#954 L1: questionnaire double-submit", () => {
  async function questionnaire() {
    const { event } = await seed();
    const question = await db.rSVPField.create({
      data: { eventId: event.id, label: "Diet", fieldType: "TEXT", required: true },
    });
    return { event, question };
  }

  it("accepts concurrent submits from one account and keeps one submission", async () => {
    const { event, question } = await questionnaire();
    const guest = await db.user.create({ data: { email: "guest@example.com", name: "Guest" } });
    m.session.mockResolvedValue({ userId: guest.id, email: guest.email });

    const answers = ["Vegan", "Vegetarian", "None", "Halal", "Kosher", "Pescatarian"];
    const results = await Promise.all(
      answers.map((value) =>
        submitQuestionnaireResponse({
          eventId: event.id,
          respondentName: "Guest",
          answers: { [question.id]: value },
        })
      )
    );

    expect(results.map((r) => r.success)).toEqual(answers.map(() => true));
    const submissions = await db.questionnaireSubmission.findMany({
      where: { eventId: event.id },
      include: { answers: true },
    });
    expect(submissions).toHaveLength(1);
    expect(submissions[0].userId).toBe(guest.id);
    expect(submissions[0].answers).toHaveLength(1);
    expect(answers).toContain(submissions[0].answers[0].value);
  });

  it("accepts concurrent submits from one anonymous browser", async () => {
    const { event, question } = await questionnaire();
    m.session.mockResolvedValue(null);
    m.cookie.mockReturnValue({ value: VOTER_TOKEN });

    const results = await Promise.all(
      ["A", "B", "C", "D"].map((value) =>
        submitQuestionnaireResponse({
          eventId: event.id,
          respondentName: "Visitor",
          answers: { [question.id]: value },
        })
      )
    );

    expect(results.every((r) => r.success)).toBe(true);
    const submissions = await db.questionnaireSubmission.findMany({ where: { eventId: event.id } });
    expect(submissions).toHaveLength(1);
    expect(submissions[0].voterTokenHash).toBe(hashToken(VOTER_TOKEN));
  });
});

describe("#954 L2: anonymous vote linking is all-or-nothing", () => {
  const FAIL_FN = "issue_954_fail_vote_link";

  async function pollFixture() {
    const { event } = await seed({ rsvpEnabled: true });
    const poll = await db.poll.create({
      data: { eventId: event.id, question: "Snacks?", multiChoice: true, requireRsvp: false },
    });
    const [chips, fruit] = await Promise.all([
      db.pollOption.create({ data: { pollId: poll.id, text: "Chips" } }),
      db.pollOption.create({ data: { pollId: poll.id, text: "Fruit" } }),
    ]);
    const rsvp = await db.rSVP.create({
      data: { eventId: event.id, guestName: "Alice", status: "GOING" },
    });
    const voterTokenHash = hashToken(VOTER_TOKEN);
    // Alice's RSVP already voted Chips; her browser also voted Chips and Fruit
    // anonymously before she responded.
    await db.pollVote.create({
      data: { pollId: poll.id, pollOptionId: chips.id, rsvpId: rsvp.id, voterName: "Alice" },
    });
    for (const option of [chips, fruit]) {
      await db.pollVote.create({
        data: { pollId: poll.id, pollOptionId: option.id, voterTokenHash, voterName: "Visitor" },
      });
    }
    return { event, poll, rsvp, chips, fruit, voterTokenHash };
  }

  afterEach(async () => {
    await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${FAIL_FN} ON "PollVote"`);
    await db.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${FAIL_FN}()`);
  });

  it("links the browser's votes and drops the duplicate", async () => {
    const { event, rsvp, chips, fruit, voterTokenHash } = await pollFixture();

    await linkAnonymousPollVotes({
      rsvpId: rsvp.id,
      eventId: event.id,
      voterTokenHash,
      voterName: "Alice",
    });

    const votes = await db.pollVote.findMany({ orderBy: { pollOptionId: "asc" } });
    expect(votes).toHaveLength(2);
    expect(votes.every((v) => v.rsvpId === rsvp.id && v.voterTokenHash === null)).toBe(true);
    expect(votes.map((v) => v.pollOptionId).sort()).toEqual([chips.id, fruit.id].sort());
    expect(votes.every((v) => v.voterName === "Alice")).toBe(true);
  });

  it("keeps every anonymous vote when the final update fails", async () => {
    const { event, rsvp, voterTokenHash } = await pollFixture();
    // Fail the step that moves anonymous votes onto the RSVP, after the
    // duplicate anonymous vote has already been deleted.
    await db.$executeRawUnsafe(`
      CREATE FUNCTION ${FAIL_FN}() RETURNS trigger AS $$
      BEGIN
        IF OLD."rsvpId" IS NULL AND NEW."rsvpId" IS NOT NULL THEN
          RAISE EXCEPTION 'simulated vote-link failure';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await db.$executeRawUnsafe(
      `CREATE TRIGGER ${FAIL_FN} BEFORE UPDATE ON "PollVote" FOR EACH ROW EXECUTE FUNCTION ${FAIL_FN}()`
    );

    await expect(
      linkAnonymousPollVotes({ rsvpId: rsvp.id, eventId: event.id, voterTokenHash, voterName: "A" })
    ).rejects.toThrow();

    expect(await db.pollVote.count({ where: { voterTokenHash, rsvpId: null } })).toBe(2);
    expect(await db.pollVote.count({ where: { rsvpId: rsvp.id } })).toBe(1);
  });
});

describe("#954 L5: erasing RSVPs on an info-only event", () => {
  async function dormantFixture() {
    const { host, event } = await seed({ rsvpEnabled: false });
    const question = await db.rSVPField.create({
      data: { eventId: event.id, label: "Diet", fieldType: "TEXT" },
    });
    const poll = await db.poll.create({ data: { eventId: event.id, question: "Music?" } });
    const option = await db.pollOption.create({ data: { pollId: poll.id, text: "Jazz" } });
    const dish = await db.potluckItem.create({
      data: { eventId: event.id, label: "Salad", quantity: 3 },
    });
    const rsvps = [];
    for (const guestName of ["Alice", "Bob"]) {
      const rsvp = await db.rSVP.create({
        data: {
          eventId: event.id,
          guestName,
          guestEmail: `${guestName.toLowerCase()}@example.com`,
          status: "GOING",
          plusOneCount: 1,
          answers: { create: { rsvpFieldId: question.id, value: "Vegan" } },
          plusOneGuests: { create: { name: `${guestName}'s friend` } },
        },
      });
      await db.pollVote.create({
        data: { pollId: poll.id, pollOptionId: option.id, rsvpId: rsvp.id, voterName: guestName },
      });
      await db.potluckClaim.create({
        data: { potluckItemId: dish.id, rsvpId: rsvp.id, guestName },
      });
      rsvps.push(rsvp);
    }
    await db.checkIn.create({ data: { eventId: event.id, rsvpId: rsvps[0].id } });
    const anonymousVote = await db.pollVote.create({
      data: {
        pollId: poll.id,
        pollOptionId: option.id,
        voterTokenHash: hashToken(VOTER_TOKEN),
        voterName: "Visitor",
      },
    });
    await db.invitation.create({
      data: { eventId: event.id, sentTo: "carol@example.com", channel: "EMAIL" },
    });
    // A host's own claim, made without an RSVP, is not dormant guest data.
    const hostClaim = await db.potluckClaim.create({
      data: { potluckItemId: dish.id, userId: host.id, guestName: "Host" },
    });
    m.session.mockResolvedValue({ userId: host.id, email: host.email, role: "HOST" });
    return { host, event, rsvps, anonymousVote, hostClaim };
  }

  it("lets a host delete a single RSVP while RSVPs are off", async () => {
    const { rsvps } = await dormantFixture();

    await expect(deleteRsvpAsHost(rsvps[0].id)).resolves.toEqual({ success: true });

    expect(await db.rSVP.findUnique({ where: { id: rsvps[0].id } })).toBeNull();
  });

  it("erases every RSVP with its answers, plus-ones, check-in, votes and potluck claims", async () => {
    const { event, anonymousVote, hostClaim } = await dormantFixture();
    const other = await seed({ rsvpEnabled: false });
    await db.rSVP.create({
      data: { eventId: other.event.id, guestName: "Elsewhere", status: "GOING" },
    });

    await expect(deleteDormantRsvps(event.id)).resolves.toEqual({ success: true, count: 2 });

    expect(await db.rSVP.count({ where: { eventId: event.id } })).toBe(0);
    expect(await db.rSVPAnswer.count()).toBe(0);
    expect(await db.plusOneGuest.count()).toBe(0);
    expect(await db.checkIn.count()).toBe(0);
    // Only the anonymous vote remains; votes cast with the RSVPs are gone.
    expect((await db.pollVote.findMany()).map((v) => v.id)).toEqual([anonymousVote.id]);
    // Their potluck claims are released; the host's own claim stays.
    expect((await db.potluckClaim.findMany()).map((c) => c.id)).toEqual([hostClaim.id]);
    // Invitations and other events are untouched.
    expect(await db.invitation.count({ where: { eventId: event.id } })).toBe(1);
    expect(await db.rSVP.count({ where: { eventId: other.event.id } })).toBe(1);
    expect(logActivity).toHaveBeenCalledWith(
      event.id,
      "rsvp_delete",
      "2 dormant RSVPs were removed"
    );
  });

  it("refuses while the event collects RSVPs", async () => {
    const { event } = await dormantFixture();
    await db.event.update({ where: { id: event.id }, data: { rsvpEnabled: true } });

    await expect(deleteDormantRsvps(event.id)).resolves.toEqual({
      success: false,
      error: "Turn off Collect RSVPs before deleting dormant RSVPs.",
    });
    expect(await db.rSVP.count({ where: { eventId: event.id } })).toBe(2);
  });

  it("refuses guests and signed-out visitors", async () => {
    const { event } = await dormantFixture();
    const guest = await db.user.create({ data: { email: "guest@example.com", role: "GUEST" } });

    m.session.mockResolvedValue({ userId: guest.id, email: guest.email, role: "GUEST" });
    await expect(deleteDormantRsvps(event.id)).rejects.toThrow("Forbidden");
    m.session.mockResolvedValue(null);
    await expect(deleteDormantRsvps(event.id)).rejects.toThrow("Unauthorized");

    expect(await db.rSVP.count({ where: { eventId: event.id } })).toBe(2);
  });

  it("lets a co-host erase them", async () => {
    const { event } = await dormantFixture();
    const cohost = await db.user.create({ data: { email: "co@example.com", role: "HOST" } });
    await db.eventCoHost.create({ data: { eventId: event.id, userId: cohost.id } });
    m.session.mockResolvedValue({ userId: cohost.id, email: cohost.email, role: "HOST" });

    await expect(deleteDormantRsvps(event.id)).resolves.toEqual({ success: true, count: 2 });
  });
});
