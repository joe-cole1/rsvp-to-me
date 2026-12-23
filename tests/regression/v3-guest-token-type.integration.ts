// Root cause (v3.0.0 final QC, blocker 1): RSVP edit links were looked up without
// validation. They are validated first, and normal links and signed-in guests work as before.
import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "@/tests/integration/helpers/db";

const m = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("@/lib/session", () => ({ getSession: m.session }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: vi.fn() }),
  headers: async () => new Headers(),
}));

import { claimPotluckItem, unclaimPotluckItem } from "@/app/actions/event/potluck";
import { addPollOption, castVote } from "@/app/actions/event/polls";
import { findApprovedGuestByToken, findOwnedRsvpIds } from "@/app/actions/event/shared";
import { canGuestParticipate, resolveEventAccess } from "@/lib/eventAccess";

const include = { coHosts: { select: { userId: true } } } as const;
let guestId = "";
let rsvp: { id: string; editToken: string };
let ids: { item: string; poll: string; option: string };
const load = () => db.event.findFirstOrThrow({ include });

beforeEach(async () => {
  await truncateAll();
  vi.stubEnv("TURNSTILE_SITE_KEY", "");
  vi.stubEnv("TURNSTILE_SECRET_KEY", "");
  m.session.mockResolvedValue(null);
  guestId = (await db.user.create({ data: { email: "guest@example.test" } })).id;
  const event = await db.event.create({
    data: {
      title: "Party",
      slug: "token-type",
      startAt: new Date("2099-01-01T12:00:00Z"),
      status: "PUBLISHED",
      visibility: "PRIVATE",
      host: { create: { name: "Host", email: "host@example.test", role: "HOST" } },
      potluckItems: { create: { label: "Salad", quantity: 4 } },
      polls: {
        create: {
          question: "Day?",
          requireRsvp: true,
          allowGuestsToAdd: true,
          options: { create: { text: "Friday" } },
        },
      },
    },
    include: { potluckItems: true, polls: { include: { options: true } } },
  });
  ids = {
    item: event.potluckItems[0].id,
    poll: event.polls[0].id,
    option: event.polls[0].options[0].id,
  };
  rsvp = await db.rSVP.create({
    data: {
      eventId: event.id,
      guestName: "Ada",
      userId: guestId,
      status: "GOING",
      approved: true,
      responded: true,
    },
  });
});

const notTokens = () => [42, true, [rsvp.editToken]];
const settled = async (run: () => Promise<unknown>) => {
  try {
    return { result: await run() };
  } catch (error) {
    return { error: (error as Error).message };
  }
};

describe("a guest edit token must be a string", () => {
  it("finds nobody for anything else, and the guest for the real token", async () => {
    const event = await load();
    for (const token of notTokens()) {
      expect(await findApprovedGuestByToken(token, event.id)).toBeNull();
      expect(await findOwnedRsvpIds(event.id, { editToken: token })).toEqual({
        provenByToken: false,
        rsvpIds: [],
      });
      expect(await resolveEventAccess(event, event.slug, { token })).toMatchObject({
        hasValidToken: false,
        decision: "private-blocked",
      });
      expect(await canGuestParticipate(event, { token })).toBe(false);
    }
    const token = rsvp.editToken;
    expect(await findApprovedGuestByToken(token, event.id)).toMatchObject({ id: rsvp.id });
    expect(await findOwnedRsvpIds(event.id, { editToken: token })).toEqual({
      provenByToken: true,
      rsvpIds: [rsvp.id],
    });
    expect(await canGuestParticipate(event, { token })).toBe(true);
  });

  it("still admits a signed-in guest through their own RSVP", async () => {
    m.session.mockResolvedValue({ userId: guestId, email: "guest@example.test", role: "GUEST" });
    const event = await load();
    for (const token of notTokens())
      expect(await resolveEventAccess(event, event.slug, { token })).toMatchObject({
        isLoggedInGuest: true,
        decision: "granted",
      });
  });

  it("refuses claims, releases, votes and write-ins as it does without a token", async () => {
    const as = (token: unknown) => token as string | undefined;
    const attempts = (claimId: string, token: unknown) => [
      () => claimPotluckItem(ids.item, "Ada", 1, as(token)),
      () => unclaimPotluckItem(ids.item, claimId, as(token)),
      () => castVote(ids.poll, ids.option, "Ada", true, as(token)),
      () => castVote(ids.poll, ids.option, "Ada", false, as(token)),
      () => addPollOption(ids.poll, "Saturday", "Ada", as(token)),
    ];
    // The real token works first, so there is a claim and a vote to protect.
    await claimPotluckItem(ids.item, "Ada", 1, rsvp.editToken);
    await castVote(ids.poll, ids.option, "Ada", true, rsvp.editToken);
    const claim = await db.potluckClaim.findFirstOrThrow();
    const counts = async () => [
      await db.potluckClaim.count(),
      await db.pollVote.count(),
      await db.pollOption.count(),
    ];
    expect(await counts()).toEqual([1, 1, 1]);

    const without = [];
    for (const attempt of attempts(claim.id, undefined)) without.push(await settled(attempt));
    for (const token of notTokens()) {
      const outcomes = [];
      for (const attempt of attempts(claim.id, token)) outcomes.push(await settled(attempt));
      expect(outcomes).toEqual(without);
    }
    expect(await counts()).toEqual([1, 1, 1]);

    await castVote(ids.poll, ids.option, "Ada", false, rsvp.editToken);
    expect(await unclaimPotluckItem(ids.item, claim.id, rsvp.editToken)).toMatchObject({
      success: true,
    });
    expect(await counts()).toEqual([0, 0, 1]);
  });
});
