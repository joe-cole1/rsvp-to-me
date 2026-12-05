vi.mock("@/lib/rateLimit", () => ({ rateLimit: vi.fn(async () => ({ success: true })) }));
import "@/tests/helpers/english-request-locale";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ZodError } from "zod";

const {
  mockEventFindUnique,
  mockPollCreate,
  mockPollFindUnique,
  mockPollDelete,
  mockPollUpdate,
  mockPollOptionCreateMany,
  mockPollOptionCreate,
  mockPollOptionFindFirst,
  mockPollOptionFindUnique,
  mockPollOptionDelete,
  mockPollVoteDeleteMany,
  mockPollVoteUpsert,
  mockRsvpFindFirst,
  mockRsvpFindMany,
  mockGetSession,
  mockUserFindUnique,
  mockActivityEventCreate,
  mockCookieGet,
  mockPollVoteFindMany,
} = vi.hoisted(() => ({
  mockRsvpFindMany: vi.fn(),
  mockCookieGet: vi.fn(),
  mockPollVoteFindMany: vi.fn(),
  mockEventFindUnique: vi.fn(),
  mockPollCreate: vi.fn(),
  mockPollFindUnique: vi.fn(),
  mockPollDelete: vi.fn(),
  mockPollUpdate: vi.fn(),
  mockPollOptionCreateMany: vi.fn(),
  mockPollOptionCreate: vi.fn(),
  mockPollOptionFindFirst: vi.fn(),
  mockPollOptionFindUnique: vi.fn(),
  mockPollOptionDelete: vi.fn(),
  mockPollVoteDeleteMany: vi.fn(),
  mockPollVoteUpsert: vi.fn(),
  mockRsvpFindFirst: vi.fn(),
  mockGetSession: vi.fn(),
  mockUserFindUnique: vi.fn(),
  mockActivityEventCreate: vi.fn().mockResolvedValue({}),
}));

vi.mock("@/lib/db", () => {
  const dbClient = {
    $executeRaw: vi.fn(),
    event: { findUnique: mockEventFindUnique },
    poll: {
      create: mockPollCreate,
      findUnique: mockPollFindUnique,
      delete: mockPollDelete,
      update: mockPollUpdate,
    },
    pollOption: {
      createMany: mockPollOptionCreateMany,
      create: mockPollOptionCreate,
      findFirst: mockPollOptionFindFirst,
      findUnique: mockPollOptionFindUnique,
      delete: mockPollOptionDelete,
    },
    pollVote: {
      deleteMany: mockPollVoteDeleteMany,
      create: mockPollVoteUpsert,
      findMany: mockPollVoteFindMany,
    },
    rSVP: {
      findFirst: mockRsvpFindFirst,
      findMany: mockRsvpFindMany,
    },
    user: {
      findUnique: mockUserFindUnique,
    },
    activityEvent: {
      create: mockActivityEventCreate,
    },
  };
  return {
    db: {
      ...dbClient,
      $transaction: vi.fn((cb) => cb(dbClient)),
    },
  };
});

vi.mock("@/lib/session", () => ({ getSession: mockGetSession }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// #979: guest votes and write-ins on every poll pass the event page's gate,
// which reads the password-unlock cookie.
vi.mock("next/headers", () => ({
  cookies: vi.fn().mockResolvedValue({ get: mockCookieGet, set: vi.fn() }),
}));
vi.mock("@/lib/email", () => ({
  sendRsvpConfirmationEmail: vi.fn(),
  sendBlastEmail: vi.fn(),
}));
vi.mock("@/lib/sms", () => ({
  sendRsvpConfirmationSms: vi.fn(),
  sendSmsBlast: vi.fn(),
}));

import {
  createPoll,
  deletePoll,
  castVote,
  addPollOption,
  updatePollSettings,
  deletePollOption,
} from "@/app/actions/event";

const HOST_ID = "host-1";
const COHOST_ID = "cohost-1";
const GUEST_ID = "guest-1";
const EVENT_ID = "event-1";
const EVENT_SLUG = "test-event";

function asHost() {
  mockGetSession.mockResolvedValue({ userId: HOST_ID, email: "host@example.com" });
}

function asCohost() {
  mockGetSession.mockResolvedValue({ userId: COHOST_ID, email: "cohost@example.com" });
}

function asGuest() {
  mockGetSession.mockResolvedValue({ userId: GUEST_ID, email: "guest@example.com" });
}

// The event fields castVote and addPollOption select with a poll.
function pollEventRow() {
  return {
    id: EVENT_ID,
    hostId: HOST_ID,
    slug: EVENT_SLUG,
    status: "PUBLISHED",
    visibility: "PUBLIC",
    passwordHash: null,
    rsvpEnabled: true,
    coHosts: [],
  };
}

function hostEventRow(overrides = {}) {
  return { hostId: HOST_ID, slug: EVENT_SLUG, rsvpEnabled: true, coHosts: [], ...overrides };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCookieGet.mockReturnValue(undefined);
  mockRsvpFindMany.mockResolvedValue([]);
  // The vote a retraction removes, read first for its stored name (#980).
  mockPollVoteFindMany.mockResolvedValue([{ voterName: "Stored Voter" }]);
});

// ── createPoll ─────────────────────────────────────────────────────────────────

describe("createPoll", () => {
  beforeEach(() => {
    asHost();
    mockEventFindUnique.mockResolvedValue(hostEventRow());
    mockPollCreate.mockResolvedValue({ id: "poll-1" });
    mockUserFindUnique.mockResolvedValue({ name: "Host Person" });
  });

  it("creates a poll successfully when authorized", async () => {
    const result = await createPoll(
      EVENT_ID,
      "What should we eat?",
      ["Pizza", "Tacos"],
      false,
      true
    );
    expect(result.success).toBe(true);
    expect(result.id).toBe("poll-1");
    expect(mockPollCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventId: EVENT_ID,
          question: "What should we eat?",
          multiChoice: false,
          allowGuestsToAdd: true,
        }),
      })
    );
    expect(mockPollOptionCreateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          { pollId: "poll-1", text: "Pizza" },
          { pollId: "poll-1", text: "Tacos" },
        ],
      })
    );
  });

  it("throws Forbidden when unauthorized user tries to create a poll", async () => {
    mockGetSession.mockResolvedValue({ userId: "stranger", email: "stranger@example.com" });
    await expect(createPoll(EVENT_ID, "Question", [], false, true)).rejects.toThrow("Forbidden");
  });

  it("throws validation error for empty question", async () => {
    await expect(createPoll(EVENT_ID, "   ", [], false, true)).rejects.toThrow(ZodError);
  });

  it("handles logActivity failure silently when creating a poll", async () => {
    mockActivityEventCreate.mockRejectedValueOnce(new Error("Activity log failed"));
    const result = await createPoll(
      EVENT_ID,
      "What should we eat?",
      ["Pizza", "Tacos"],
      false,
      true
    );
    expect(result.success).toBe(true);
  });
});

// ── deletePoll ─────────────────────────────────────────────────────────────────

describe("deletePoll", () => {
  beforeEach(() => {
    asHost();
    mockPollFindUnique.mockResolvedValue({ eventId: EVENT_ID });
    mockEventFindUnique.mockResolvedValue(hostEventRow());
    mockPollDelete.mockResolvedValue({ id: "poll-1" });
  });

  it("deletes a poll successfully when host deletes", async () => {
    const result = await deletePoll("poll-1");
    expect(result.success).toBe(true);
    expect(mockPollDelete).toHaveBeenCalledWith({ where: { id: "poll-1" } });
  });

  it("deletes a poll successfully when co-host deletes", async () => {
    asCohost();
    mockEventFindUnique.mockResolvedValue(hostEventRow({ coHosts: [{ userId: COHOST_ID }] }));
    const result = await deletePoll("poll-1");
    expect(result.success).toBe(true);
  });

  it("throws Forbidden when a regular user tries to delete the poll", async () => {
    asGuest();
    await expect(deletePoll("poll-1")).rejects.toThrow("Forbidden");
  });
});

// ── castVote ───────────────────────────────────────────────────────────────────

describe("castVote", () => {
  beforeEach(() => {
    mockPollFindUnique.mockResolvedValue({
      id: "poll-1",
      eventId: EVENT_ID,
      multiChoice: false,
      hideVoters: false,
      requireRsvp: true,
      event: pollEventRow(),
    });
    mockPollOptionFindUnique.mockResolvedValue({ id: "option-1", text: "Pizza" });
  });

  it("allows a host to vote without a guest RSVP ID", async () => {
    asHost();
    const result = await castVote("poll-1", "option-1", "Host Person", true);
    expect(result.success).toBe(true);
    expect(mockPollVoteUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ pollOptionId: "option-1", userId: HOST_ID, rsvpId: null }),
      })
    );
  });

  it("allows an approved guest to vote using their editToken (SEC-24)", async () => {
    mockGetSession.mockResolvedValue(null); // Guest is not logged in as host
    mockRsvpFindFirst.mockResolvedValue({
      id: "rsvp-1",
      guestName: "Alice",
      status: "GOING",
      responded: true,
    });

    const result = await castVote("poll-1", "option-1", "Alice", true, "tok-alice");
    expect(result.success).toBe(true);
    // Authorized by the SECRET editToken, not the public rsvpId.
    expect(mockRsvpFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { editToken: "tok-alice", eventId: EVENT_ID, approved: true },
      })
    );
  });

  it("throws Unauthorized for a guest with no editToken", async () => {
    mockGetSession.mockResolvedValue(null);
    await expect(castVote("poll-1", "option-1", "Alice", true)).rejects.toThrow(
      "Unauthorized: a valid approved RSVP is required to vote"
    );
  });

  it("throws Unauthorized if the editToken doesn't map to an approved RSVP", async () => {
    mockGetSession.mockResolvedValue(null);
    mockRsvpFindFirst.mockResolvedValue(null);
    await expect(castVote("poll-1", "option-1", "Alice", true, "tok-bad")).rejects.toThrow(
      "Unauthorized: a valid approved RSVP is required to vote"
    );
  });

  it("records the vote under the RSVP-derived name, ignoring the client-supplied name (SEC-24)", async () => {
    // The token belongs to Alice's RSVP; the client claims to be "Bob". The
    // vote must be recorded as Alice — the client name is never trusted.
    mockGetSession.mockResolvedValue(null);
    mockRsvpFindFirst.mockResolvedValue({
      id: "rsvp-1",
      guestName: "Alice",
      status: "GOING",
      responded: true,
    });

    const result = await castVote("poll-1", "option-1", "Bob", true, "tok-alice");
    expect(result.success).toBe(true);
    expect(mockPollVoteUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          pollOptionId: "option-1",
          voterName: "Alice",
          rsvpId: "rsvp-1",
          userId: null,
        }),
      })
    );
  });

  it("clears other votes on single-choice polls when voting", async () => {
    asHost();
    // mockPollFindUnique specifies multiChoice: false
    const result = await castVote("poll-1", "option-1", "Host Person", true);
    expect(result.success).toBe(true);
    expect(mockPollVoteDeleteMany).toHaveBeenCalledWith({
      where: { pollId: "poll-1", userId: HOST_ID, rsvpId: null },
    });
  });

  it("does not clear other votes on multi-choice polls when voting", async () => {
    asHost();
    mockPollFindUnique.mockResolvedValue({
      id: "poll-1",
      eventId: EVENT_ID,
      multiChoice: true,
      requireRsvp: true,
      event: pollEventRow(),
    });

    const result = await castVote("poll-1", "option-1", "Host Person", true);
    expect(result.success).toBe(true);
    expect(mockPollVoteDeleteMany).toHaveBeenCalledWith({
      where: { pollId: "poll-1", pollOptionId: "option-1", userId: HOST_ID, rsvpId: null },
    });
  });

  it("deletes a vote when isVoted is false (retracting a vote)", async () => {
    asHost();
    const result = await castVote("poll-1", "option-1", "Host Person", false);
    expect(result.success).toBe(true);
    expect(mockPollVoteDeleteMany).toHaveBeenCalledWith({
      where: { pollId: "poll-1", pollOptionId: "option-1", userId: HOST_ID, rsvpId: null },
    });
  });

  it("logs activity when a vote is cast in a public poll", async () => {
    asHost();
    // hideVoters is false by default in beforeEach
    const result = await castVote("poll-1", "option-1", "Host Person", true);
    expect(result.success).toBe(true);
    expect(mockActivityEventCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: "poll_vote",
          actorName: "Host Person",
        }),
      })
    );
  });

  it("does not log activity when a vote is cast in an anonymous poll", async () => {
    asHost();
    mockPollFindUnique.mockResolvedValue({
      id: "poll-1",
      eventId: EVENT_ID,
      multiChoice: false,
      hideVoters: true,
      requireRsvp: true,
      event: pollEventRow(),
    });

    const result = await castVote("poll-1", "option-1", "Host Person", true);
    expect(result.success).toBe(true);
    expect(mockActivityEventCreate).not.toHaveBeenCalled();
  });

  it("handles logActivity failure silently when casting a vote", async () => {
    asHost();
    mockActivityEventCreate.mockRejectedValueOnce(new Error("Activity log failed"));
    const result = await castVote("poll-1", "option-1", "Host Person", true);
    expect(result.success).toBe(true);
  });

  // #979: RSVP-required polls now pass the same publication and access gate as
  // open polls before a guest adds a vote.
  const aliceRsvp = { id: "rsvp-1", guestName: "Alice", status: "GOING", responded: true };

  it.each(["CANCELLED", "DRAFT"])("rejects a guest vote on a %s event (#979)", async (status) => {
    mockGetSession.mockResolvedValue(null);
    mockRsvpFindFirst.mockResolvedValue(aliceRsvp);
    mockPollFindUnique.mockResolvedValue({
      id: "poll-1",
      eventId: EVENT_ID,
      requireRsvp: true,
      event: { ...pollEventRow(), status },
    });
    await expect(castVote("poll-1", "option-1", "Alice", true, "tok-alice")).rejects.toThrow(
      "Forbidden"
    );
    expect(mockPollVoteUpsert).not.toHaveBeenCalled();
  });

  it("rejects a token-holder's vote on a password-protected event they have not unlocked (#979)", async () => {
    mockGetSession.mockResolvedValue(null);
    mockRsvpFindFirst.mockResolvedValue(aliceRsvp);
    mockPollFindUnique.mockResolvedValue({
      id: "poll-1",
      eventId: EVENT_ID,
      requireRsvp: true,
      event: { ...pollEventRow(), passwordHash: "hash" },
    });
    await expect(castVote("poll-1", "option-1", "Alice", true, "tok-alice")).rejects.toThrow(
      "Forbidden"
    );
    expect(mockPollVoteUpsert).not.toHaveBeenCalled();
  });

  it("lets a guest retract their own RSVP vote after the event is cancelled (#979 cleanup)", async () => {
    mockGetSession.mockResolvedValue(null);
    // Owner proof is the edit token alone: an unapproved, NO RSVP still owns its votes.
    mockRsvpFindFirst.mockResolvedValue({ id: "rsvp-1" });
    mockPollFindUnique.mockResolvedValue({
      id: "poll-1",
      eventId: EVENT_ID,
      requireRsvp: true,
      event: { ...pollEventRow(), status: "CANCELLED" },
    });
    const result = await castVote("poll-1", "option-1", "Alice", false, "tok-alice");
    expect(result.success).toBe(true);
    expect(mockRsvpFindFirst).toHaveBeenCalledWith({
      where: { editToken: "tok-alice", eventId: EVENT_ID },
      select: { id: true },
    });
    expect(mockPollVoteDeleteMany).toHaveBeenCalledWith({
      where: { pollId: "poll-1", pollOptionId: "option-1", OR: [{ rsvpId: { in: ["rsvp-1"] } }] },
    });
  });

  it("refuses a guest retraction on a DELETED event (#979 cleanup)", async () => {
    mockGetSession.mockResolvedValue(null);
    mockRsvpFindFirst.mockResolvedValue({ id: "rsvp-1" });
    mockPollFindUnique.mockResolvedValue({
      id: "poll-1",
      eventId: EVENT_ID,
      requireRsvp: true,
      event: { ...pollEventRow(), status: "DELETED" },
    });
    await expect(castVote("poll-1", "option-1", "Alice", false, "tok-alice")).rejects.toThrow(
      "Forbidden"
    );
    expect(mockPollVoteDeleteMany).not.toHaveBeenCalled();
  });
});

// ── addPollOption ──────────────────────────────────────────────────────────────

describe("addPollOption", () => {
  beforeEach(() => {
    mockPollFindUnique.mockResolvedValue({
      id: "poll-1",
      eventId: EVENT_ID,
      allowGuestsToAdd: true,
      requireRsvp: true,
      event: pollEventRow(),
    });
    mockPollOptionFindFirst.mockResolvedValue(null); // No existing duplicate option
    mockPollOptionCreate.mockResolvedValue({ id: "option-new" });
  });

  it("allows a host to add a poll option", async () => {
    asHost();
    const result = await addPollOption("poll-1", "Fancy Cocktails", "Host Person");
    expect(result.success).toBe(true);
    expect(result.id).toBe("option-new");
    expect(mockPollOptionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          pollId: "poll-1",
          text: "Fancy Cocktails",
          creatorName: null, // Host creator is null
        }),
      })
    );
  });

  it("allows an approved guest to suggest an option using their editToken (SEC-24)", async () => {
    mockGetSession.mockResolvedValue(null);
    mockRsvpFindFirst.mockResolvedValue({
      id: "rsvp-1",
      guestName: "Alice",
      status: "GOING",
      responded: true,
    });

    const result = await addPollOption("poll-1", "Gin & Tonic", "Alice", "tok-alice");
    expect(result.success).toBe(true);
    expect(mockRsvpFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { editToken: "tok-alice", eventId: EVENT_ID, approved: true },
      })
    );
    expect(mockPollOptionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          pollId: "poll-1",
          text: "Gin & Tonic",
          creatorName: "Alice",
        }),
      })
    );
  });

  it("records the option under the RSVP-derived creator name, ignoring the client name (SEC-24)", async () => {
    mockGetSession.mockResolvedValue(null);
    mockRsvpFindFirst.mockResolvedValue({
      id: "rsvp-1",
      guestName: "Alice",
      status: "GOING",
      responded: true,
    });
    // Client claims to be "Bob" but presents Alice's token → stored as Alice.
    const result = await addPollOption("poll-1", "Gin & Tonic", "Bob", "tok-alice");
    expect(result.success).toBe(true);
    expect(mockPollOptionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ creatorName: "Alice" }),
      })
    );
  });

  it("throws error if guest suggests an option but allowGuestsToAdd is false", async () => {
    mockPollFindUnique.mockResolvedValue({
      id: "poll-1",
      eventId: EVENT_ID,
      allowGuestsToAdd: false,
      requireRsvp: true,
      event: pollEventRow(),
    });

    mockGetSession.mockResolvedValue(null);
    await expect(addPollOption("poll-1", "Gin & Tonic", "Alice", "tok-alice")).rejects.toThrow(
      "Guests are not allowed to add options to this poll"
    );
  });

  it("throws error if option already exists", async () => {
    asHost();
    mockPollOptionFindFirst.mockResolvedValue({ id: "existing-opt" });
    await expect(addPollOption("poll-1", "Fancy Cocktails", "Host Person")).rejects.toThrow(
      "Option already exists"
    );
  });

  it("throws validation error for empty option text", async () => {
    asHost();
    await expect(addPollOption("poll-1", "   ", "Host Person")).rejects.toThrow(ZodError);
  });
  it("throws error if poll is locked", async () => {
    asHost();
    mockPollFindUnique.mockResolvedValue({
      id: "poll-1",
      eventId: EVENT_ID,
      locked: true,
      event: { hostId: HOST_ID, slug: EVENT_SLUG, coHosts: [] },
    });
    await expect(addPollOption("poll-1", "Fries", "Host Person")).rejects.toThrow(
      "This poll is locked"
    );
  });

  it("handles logActivity failure silently when adding poll option", async () => {
    asHost();
    mockActivityEventCreate.mockRejectedValueOnce(new Error("Activity log failed"));
    const result = await addPollOption("poll-1", "Fancy Cocktails", "Host Person");
    expect(result.success).toBe(true);
  });

  it("rejects a guest write-in on a cancelled event (#979)", async () => {
    mockGetSession.mockResolvedValue(null);
    mockRsvpFindFirst.mockResolvedValue({
      id: "rsvp-1",
      guestName: "Alice",
      status: "GOING",
      responded: true,
    });
    mockPollFindUnique.mockResolvedValue({
      id: "poll-1",
      eventId: EVENT_ID,
      allowGuestsToAdd: true,
      requireRsvp: true,
      event: { ...pollEventRow(), status: "CANCELLED" },
    });
    await expect(addPollOption("poll-1", "Gin & Tonic", "Alice", "tok-alice")).rejects.toThrow(
      "Forbidden"
    );
    expect(mockPollOptionCreate).not.toHaveBeenCalled();
  });
});

describe("locked polls voting", () => {
  it("castVote throws error if poll is locked", async () => {
    asHost();
    mockPollFindUnique.mockResolvedValue({
      id: "poll-1",
      eventId: EVENT_ID,
      locked: true,
      event: { hostId: HOST_ID, slug: EVENT_SLUG, coHosts: [] },
    });
    await expect(castVote("poll-1", "option-1", "Host Person", true)).rejects.toThrow(
      "This poll is locked"
    );
  });
});

describe("updatePollSettings", () => {
  beforeEach(() => {
    asHost();
    mockPollFindUnique.mockResolvedValue({ id: "poll-1", eventId: EVENT_ID, question: "Question" });
    mockEventFindUnique.mockResolvedValue(hostEventRow());
    mockPollUpdate.mockResolvedValue({ id: "poll-1" });
  });

  it("updates poll settings successfully when host edits", async () => {
    const result = await updatePollSettings("poll-1", {
      question: "New Question",
      locked: true,
      hideVoters: true,
    });
    expect(result.success).toBe(true);
    expect(mockPollUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "poll-1" },
        data: expect.objectContaining({
          question: "New Question",
          locked: true,
          hideVoters: true,
        }),
      })
    );
  });

  it("throws Forbidden when unauthorized user tries to update settings", async () => {
    mockGetSession.mockResolvedValue({ userId: "stranger", email: "stranger@example.com" });
    await expect(updatePollSettings("poll-1", { question: "New Question" })).rejects.toThrow(
      "Forbidden"
    );
  });

  it("handles logActivity failure silently when updating poll settings", async () => {
    asHost();
    mockActivityEventCreate.mockRejectedValueOnce(new Error("Activity log failed"));
    const result = await updatePollSettings("poll-1", { locked: true });
    expect(result.success).toBe(true);
  });
});

describe("deletePollOption", () => {
  beforeEach(() => {
    asHost();
    mockPollFindUnique.mockResolvedValue({ id: "poll-1", eventId: EVENT_ID, question: "Question" });
    mockEventFindUnique.mockResolvedValue(hostEventRow());
    mockPollOptionFindUnique.mockResolvedValue({ id: "option-1", text: "Fries" });
    mockPollOptionDelete.mockResolvedValue({ id: "option-1" });
  });

  it("deletes option successfully when host deletes", async () => {
    const result = await deletePollOption("poll-1", "option-1");
    expect(result.success).toBe(true);
    expect(mockPollOptionDelete).toHaveBeenCalledWith({
      where: { id: "option-1", pollId: "poll-1" },
    });
  });

  it("throws Forbidden when unauthorized user tries to delete option", async () => {
    mockGetSession.mockResolvedValue({ userId: "stranger", email: "stranger@example.com" });
    await expect(deletePollOption("poll-1", "option-1")).rejects.toThrow("Forbidden");
  });

  it("handles logActivity failure silently when deleting poll option", async () => {
    asHost();
    mockActivityEventCreate.mockRejectedValueOnce(new Error("Activity log failed"));
    const result = await deletePollOption("poll-1", "option-1");
    expect(result.success).toBe(true);
  });
});
