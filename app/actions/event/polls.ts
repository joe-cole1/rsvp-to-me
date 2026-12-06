"use server";

import { eventActionMessage } from "./localization";

import { revalidatePath } from "next/cache";
import {
  CreatePollSchema,
  PollOptionSchema,
  PollSettingsSchema,
  PollVoterNameSchema,
} from "@/lib/schemas";
import { db } from "@/lib/db";
import { getSession } from "@/lib/session";
import { logActivity } from "@/lib/activity";
import { logSafe } from "@/lib/logger";
import {
  assertHostOrCohost,
  findApprovedGuestByToken,
  findOwnedRsvpIds,
  isHostOrCohost,
} from "./shared";
import { assertCaptcha } from "@/lib/captcha";
import { canGuestParticipate, type ParticipationEvent } from "@/lib/eventAccess";
import { rateLimit } from "@/lib/rateLimit";
import { getClientIp, isTrustedIpConfigured } from "@/lib/clientIp";
import { getOrCreatePollVoterTokenHash, readPollVoterTokenHash } from "@/lib/poll-voter-token";
import { isForeignKeyViolation } from "@/lib/prisma-errors";

type GuestPoll = {
  eventId: string;
  requireRsvp: boolean;
  event: ParticipationEvent;
};

/**
 * A non-host's standing on a poll before adding a vote or write-in: whether it
 * needs an RSVP, and the approved RSVP that the guest's secret edit token proves
 * (SEC-24), if any. Every poll, open or RSVP-required, checks the event's
 * publication and access gate first (#979), because an RSVP identity never
 * replaces it. Info-only events ignore the credentials of dormant RSVPs.
 */
async function guestPollAccess(poll: GuestPoll, guestEditToken?: string) {
  const requireRsvp = poll.event.rsvpEnabled && poll.requireRsvp;
  const activeGuestToken = poll.event.rsvpEnabled ? guestEditToken : undefined;
  if (!(await canGuestParticipate(poll.event, { token: activeGuestToken }))) {
    throw new Error(await eventActionMessage("forbidden"));
  }
  const rsvp = await findApprovedGuestByToken(activeGuestToken, poll.eventId);
  return { requireRsvp, rsvp };
}

type PollVoteIdentity =
  | { rsvpId: { in: string[] } }
  | { userId: string; rsvpId: null }
  | { voterTokenHash: string; rsvpId: null; userId: null };

/**
 * #979 owner cleanup: the vote identities a guest proves when retracting. Any
 * RSVP they own (edit token or linked account), their own account votes, and
 * their voter cookie each count; publication and the access gate do not, so a
 * guest can still remove their vote after the host cancels the event, withdraws
 * access or switches it to info-only. DELETED events refuse. Without an edit
 * token the open-poll CAPTCHA and rate limit still apply, as for voting.
 */
async function ownedVoteIdentities(
  poll: GuestPoll,
  guestEditToken: string | undefined,
  sessionUserId: string | null,
  captchaToken?: string | null
): Promise<PollVoteIdentity[]> {
  if (poll.event.status === "DELETED") throw new Error(await eventActionMessage("forbidden"));
  const { provenByToken, rsvpIds } = await findOwnedRsvpIds(poll.eventId, {
    editToken: guestEditToken,
    userId: sessionUserId,
  });
  if (!provenByToken) {
    await assertCaptcha("poll_vote", captchaToken);
    await enforcePollVoteRateLimit(poll.eventId);
  }
  const voterTokenHash = await readPollVoterTokenHash();
  return [
    ...(rsvpIds.length > 0 ? [{ rsvpId: { in: rsvpIds } }] : []),
    ...(sessionUserId ? [{ userId: sessionUserId, rsvpId: null }] : []),
    ...(voterTokenHash ? [{ voterTokenHash, rsvpId: null, userId: null }] : []),
  ];
}

async function enforcePollVoteRateLimit(eventId: string) {
  const rlKey = isTrustedIpConfigured()
    ? `poll-vote:${eventId}:${await getClientIp()}`
    : `poll-vote:${eventId}:shared`;
  const rl = await rateLimit(rlKey, isTrustedIpConfigured() ? 30 : 120, 600);
  if (!rl.success) {
    throw new Error(await eventActionMessage("voteRateLimited"));
  }
}

// ── Polls ──────────────────────────────────────────────────────────────────────

export async function createPoll(
  eventId: string,
  question: string,
  options: string[],
  multiChoice: boolean,
  allowGuestsToAdd: boolean,
  hideVoters: boolean = false,
  captchaToken?: string | null,
  requireRsvp: boolean = true
) {
  ({ question, options, multiChoice, allowGuestsToAdd, hideVoters, requireRsvp } =
    CreatePollSchema.parse({
      question,
      options,
      multiChoice,
      allowGuestsToAdd,
      hideVoters,
      requireRsvp,
    }));
  const event = await assertHostOrCohost(eventId);
  await assertCaptcha("poll_manage", captchaToken);
  if (!question.trim()) throw new Error(await eventActionMessage("questionEmpty"));
  const effectiveRequireRsvp = event.rsvpEnabled && requireRsvp;

  const cleanOptions = options.map((o) => o.trim()).filter((o) => o.length > 0);

  const poll = await db.$transaction(async (tx) => {
    const p = await tx.poll.create({
      data: {
        eventId,
        question: question.trim(),
        multiChoice,
        allowGuestsToAdd,
        hideVoters,
        requireRsvp: effectiveRequireRsvp,
      },
    });

    if (cleanOptions.length > 0) {
      await tx.pollOption.createMany({
        data: cleanOptions.map((o) => ({
          pollId: p.id,
          text: o,
        })),
      });
    }

    return p;
  });

  const session = await getSession();
  let hostName = "Host";
  if (session?.userId) {
    const user = await db.user.findUnique({
      where: { id: session.userId },
      select: { name: true, email: true },
    });
    hostName = user?.name ?? user?.email?.split("@")[0] ?? "Host";
  }

  await logActivity(
    eventId,
    "poll_create",
    `created a new poll: "${question.trim()}"`,
    hostName
  ).catch(logSafe("createPoll"));

  revalidatePath(`/e/${event.slug}`);
  return { success: true, id: poll.id };
}

export async function deletePoll(pollId: string) {
  const poll = await db.poll.findUnique({
    where: { id: pollId },
    select: { eventId: true },
  });
  if (!poll) throw new Error(await eventActionMessage("pollNotFound"));

  const event = await assertHostOrCohost(poll.eventId);

  await db.poll.delete({
    where: { id: pollId },
  });

  revalidatePath(`/e/${event.slug}`);
  return { success: true };
}

export async function castVote(
  pollId: string,
  pollOptionId: string,
  voterName: string,
  isVoted: boolean,
  guestEditToken?: string,
  captchaToken?: string | null
) {
  const poll = await db.poll.findUnique({
    where: { id: pollId },
    include: {
      event: {
        select: {
          id: true,
          hostId: true,
          slug: true,
          status: true,
          visibility: true,
          passwordHash: true,
          rsvpEnabled: true,
          coHosts: { select: { userId: true } },
        },
      },
    },
  });
  if (!poll) throw new Error(await eventActionMessage("pollNotFound"));
  if (poll.locked) throw new Error(await eventActionMessage("pollLocked"));

  // Auth verification
  const session = await getSession();
  const isHost = isHostOrCohost(session, poll.event);

  let rsvpId: string | null = null;
  let userId: string | null = null;
  let voterTokenHash: string | null = null;
  // Set only for a guest retraction: every identity the guest proves they own.
  let ownedIdentities: PollVoteIdentity[] | null = null;

  if (isHost) {
    const user = await db.user.findUnique({
      where: { id: session!.userId },
      select: { name: true },
    });
    voterName = user?.name || "Host";
    userId = session!.userId;
  } else if (!isVoted) {
    ownedIdentities = await ownedVoteIdentities(
      poll,
      guestEditToken,
      session?.userId ?? null,
      captchaToken
    );
    if (ownedIdentities.length === 0) return { success: true };
  } else {
    // SEC-24: the voter name is the RSVP's, never the client-supplied one (both
    // rsvpId and guestName are public).
    const { requireRsvp, rsvp } = await guestPollAccess(poll, guestEditToken);
    if (rsvp) {
      if (requireRsvp) {
        if (!rsvp.responded || (rsvp.status !== "GOING" && rsvp.status !== "MAYBE")) {
          throw new Error(await eventActionMessage("voteRsvpRequired"));
        }
        voterName = rsvp.guestName;
        rsvpId = rsvp.id;
      } else if (rsvp.responded !== false) {
        voterName = rsvp.guestName;
        rsvpId = rsvp.id;
      }
    }

    if (!rsvpId) {
      if (requireRsvp) {
        throw new Error(await eventActionMessage("voteRsvpRequired"));
      }
      // Open poll (`poll.requireRsvp === false`) without an approved RSVP:
      await assertCaptcha("poll_vote", captchaToken);
      await enforcePollVoteRateLimit(poll.eventId);

      if (session?.userId) {
        const user = await db.user.findUnique({
          where: { id: session.userId },
          select: { name: true },
        });
        const resolvedName = user?.name?.trim() || voterName.trim();
        const parsedName = PollVoterNameSchema.safeParse(resolvedName);
        if (!parsedName.success) {
          throw new Error(await eventActionMessage("voterNameRequired"));
        }
        voterName = parsedName.data;
        userId = session.userId;
      } else {
        const parsedName = PollVoterNameSchema.safeParse(voterName);
        if (!parsedName.success) {
          throw new Error(await eventActionMessage("voterNameRequired"));
        }
        voterName = parsedName.data;
        voterTokenHash = await getOrCreatePollVoterTokenHash();
      }
    }
  }

  const identity = rsvpId
    ? { rsvpId }
    : userId
      ? { userId, rsvpId: null }
      : { voterTokenHash: voterTokenHash!, rsvpId: null, userId: null };
  const retractWhere = ownedIdentities
    ? { pollId, pollOptionId, OR: ownedIdentities }
    : { pollId, pollOptionId, ...identity };

  const option = await db.pollOption.findUnique({
    where: { id: pollOptionId, pollId },
    select: { text: true },
  });
  if (!option) throw new Error(await eventActionMessage("optionNotFound"));

  // #980: a retraction is logged under the name stored on the removed vote,
  // never the submitted one, and only when a vote was actually removed.
  // (Typed by assertion: it is assigned inside the transaction callback.)
  let retractedVoterName = null as string | null;

  // Serialize single-choice replacement and re-check lock/option ownership.
  await db
    .$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM "Poll" WHERE id = ${pollId} FOR UPDATE`;
      const current = await tx.poll.findUnique({ where: { id: pollId } });
      if (!current || current.locked) throw new Error(await eventActionMessage("pollLocked"));
      const ownedOption = await tx.pollOption.findUnique({ where: { id: pollOptionId, pollId } });
      if (!ownedOption) throw new Error(await eventActionMessage("optionNotFound"));
      if (isVoted) {
        await tx.pollVote.deleteMany({
          where: { pollId, ...identity, ...(current.multiChoice ? { pollOptionId } : {}) },
        });
        await tx.pollVote.create({
          data: { pollId, pollOptionId, voterName, rsvpId, userId, voterTokenHash },
        });
      } else {
        const removed = await tx.pollVote.findMany({
          where: retractWhere,
          select: { voterName: true },
        });
        if (removed.length === 0) return;
        await tx.pollVote.deleteMany({ where: retractWhere });
        retractedVoterName = removed[0].voterName;
      }
    })
    .catch(async (error: unknown) => {
      // #982: the RSVP was deleted after it was checked, and its foreign key refused
      // the vote. Nothing was written.
      if (rsvpId && isForeignKeyViolation(error)) {
        throw new Error(await eventActionMessage("voteRsvpRequired"));
      }
      throw error;
    });

  // Log activity if the poll is public (not anonymous). Guest feeds re-check the
  // poll's current setting through its pollId (lib/activity-visibility.ts).
  if (!poll.hideVoters) {
    if (isVoted) {
      await logActivity(
        poll.eventId,
        "poll_vote",
        `voted for "${option.text}" in the poll "${poll.question}"`,
        voterName,
        { pollId }
      ).catch(logSafe("castVote"));
    } else if (retractedVoterName !== null) {
      await logActivity(
        poll.eventId,
        "poll_vote_retracted",
        `retracted vote for "${option.text}" in the poll "${poll.question}"`,
        retractedVoterName,
        { pollId }
      ).catch(logSafe("castVote"));
    }
  }

  revalidatePath(`/e/${poll.event.slug}`);
  return { success: true };
}

export async function addPollOption(
  pollId: string,
  text: string,
  creatorName: string,
  guestEditToken?: string,
  captchaToken?: string | null
) {
  text = PollOptionSchema.parse(text);
  if (!text.trim()) throw new Error(await eventActionMessage("optionEmpty"));
  await assertCaptcha("poll_option", captchaToken);

  const poll = await db.poll.findUnique({
    where: { id: pollId },
    include: {
      event: {
        select: {
          id: true,
          hostId: true,
          slug: true,
          status: true,
          visibility: true,
          passwordHash: true,
          rsvpEnabled: true,
          coHosts: { select: { userId: true } },
        },
      },
    },
  });
  if (!poll) throw new Error(await eventActionMessage("pollNotFound"));
  if (poll.locked) throw new Error(await eventActionMessage("pollLocked"));

  const session = await getSession();
  const isHost = isHostOrCohost(session, poll.event);

  if (!isHost) {
    if (!poll.allowGuestsToAdd) throw new Error(await eventActionMessage("guestOptionsDisabled"));
    // SEC-24: the creator name is the RSVP's.
    const { requireRsvp, rsvp } = await guestPollAccess(poll, guestEditToken);
    if (requireRsvp) {
      if (!rsvp || !rsvp.responded || (rsvp.status !== "GOING" && rsvp.status !== "MAYBE")) {
        throw new Error(await eventActionMessage("approvedRsvpRequired"));
      }
      creatorName = rsvp.guestName;
    } else if (rsvp && rsvp.responded !== false) {
      creatorName = rsvp.guestName;
    } else {
      await enforcePollVoteRateLimit(poll.eventId);
      if (session?.userId) {
        const user = await db.user.findUnique({
          where: { id: session.userId },
          select: { name: true },
        });
        creatorName = user?.name?.trim() || creatorName;
      }
      const parsedName = PollVoterNameSchema.safeParse(creatorName);
      if (!parsedName.success) throw new Error(await eventActionMessage("voterNameRequired"));
      creatorName = parsedName.data;
    }
  }

  // Check if option already exists
  const existing = await db.pollOption.findFirst({
    where: {
      pollId,
      text: {
        equals: text.trim(),
      },
    },
  });
  if (existing) throw new Error(await eventActionMessage("optionExists"));

  const option = await db.pollOption.create({
    data: {
      pollId,
      text: text.trim(),
      creatorName: isHost ? null : creatorName,
    },
  });

  // #980: an anonymous poll's write-in author stays out of the activity row;
  // `PollOption.creatorName` keeps it for the host view.
  await logActivity(
    poll.eventId,
    "poll_option_add",
    `added a new option "${text.trim()}" to the poll`,
    poll.hideVoters ? null : creatorName,
    { pollId }
  ).catch(logSafe("addPollOption"));

  revalidatePath(`/e/${poll.event.slug}`);
  return { success: true, id: option.id };
}

export async function updatePollSettings(
  pollId: string,
  data: {
    question?: string;
    multiChoice?: boolean;
    allowGuestsToAdd?: boolean;
    locked?: boolean;
    hideVoters?: boolean;
    requireRsvp?: boolean;
  },
  captchaToken?: string | null
) {
  await assertCaptcha("poll_manage", captchaToken);
  data = PollSettingsSchema.parse(data);
  const poll = await db.poll.findUnique({
    where: { id: pollId },
    select: { eventId: true, question: true },
  });
  if (!poll) throw new Error(await eventActionMessage("pollNotFound"));

  const event = await assertHostOrCohost(poll.eventId);

  const session = await getSession();
  let hostName = "Host";
  if (session?.userId) {
    const user = await db.user.findUnique({
      where: { id: session.userId },
      select: { name: true, email: true },
    });
    hostName = user?.name ?? user?.email?.split("@")[0] ?? "Host";
  }

  await db.poll.update({
    where: { id: pollId },
    data: {
      question: data.question !== undefined ? data.question.trim() : undefined,
      multiChoice: data.multiChoice,
      allowGuestsToAdd: data.allowGuestsToAdd,
      locked: data.locked,
      hideVoters: data.hideVoters,
      requireRsvp: data.requireRsvp,
    },
  });

  // Log activity for significant updates (like lock/unlock)
  if (data.locked !== undefined) {
    await logActivity(
      poll.eventId,
      data.locked ? "poll_lock" : "poll_unlock",
      `${data.locked ? "locked" : "unlocked"} the poll: "${poll.question}"`,
      hostName
    ).catch(logSafe("updatePollSettings"));
  }

  revalidatePath(`/e/${event.slug}`);
  return { success: true };
}

export async function deletePollOption(pollId: string, optionId: string) {
  const poll = await db.poll.findUnique({
    where: { id: pollId },
    select: { eventId: true, question: true },
  });
  if (!poll) throw new Error(await eventActionMessage("pollNotFound"));

  const event = await assertHostOrCohost(poll.eventId);

  const option = await db.pollOption.findUnique({
    where: { id: optionId, pollId },
    select: { text: true },
  });
  if (!option) throw new Error(await eventActionMessage("optionNotFound"));

  await db.pollOption.delete({
    where: { id: optionId, pollId },
  });

  const session = await getSession();
  let hostName = "Host";
  if (session?.userId) {
    const user = await db.user.findUnique({
      where: { id: session.userId },
      select: { name: true, email: true },
    });
    hostName = user?.name ?? user?.email?.split("@")[0] ?? "Host";
  }

  await logActivity(
    poll.eventId,
    "poll_option_delete",
    `deleted option "${option.text}" from the poll: "${poll.question}"`,
    hostName
  ).catch(logSafe("deletePollOption"));

  revalidatePath(`/e/${event.slug}`);
  return { success: true };
}
