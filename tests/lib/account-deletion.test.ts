vi.mock("@/lib/uploads", () => ({
  releaseUpload: vi.fn().mockResolvedValue(undefined),
  releaseAccountUploads: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/redis", () => ({ redisDel: vi.fn() }));
// #969: guest RSVPs go with their linked poll votes and potluck claims.
const { mockDeleteRsvpsWithLinkedRows } = vi.hoisted(() => ({
  mockDeleteRsvpsWithLinkedRows: vi.fn().mockResolvedValue(0),
}));
vi.mock("@/lib/rsvp-deletion", () => ({
  deleteRsvpsWithLinkedRows: mockDeleteRsvpsWithLinkedRows,
}));
import { describe, it, expect, vi, beforeEach } from "vitest";

const {
  mockUserUpdate,
  mockUserFindUnique,
  mockPollVoteDeleteMany,
  mockPotluckClaimDeleteMany,
  mockCoHostDeleteMany,
  mockMagicTokenDeleteMany,
  mockSessionDeleteMany,
  mockEventUpdateMany,
} = vi.hoisted(() => ({
  mockUserUpdate: vi.fn(),
  mockUserFindUnique: vi.fn(),
  mockPollVoteDeleteMany: vi.fn(),
  mockPotluckClaimDeleteMany: vi.fn(),
  mockCoHostDeleteMany: vi.fn(),
  mockMagicTokenDeleteMany: vi.fn(),
  mockSessionDeleteMany: vi.fn(),
  mockEventUpdateMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    notificationSettings: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    notificationConnection: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    notificationChallenge: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    notificationBinding: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    user: {
      upsert: vi.fn().mockResolvedValue({}),
      update: mockUserUpdate,
      findUnique: mockUserFindUnique,
    },
    async $transaction(action: (client: unknown) => Promise<unknown>) {
      return action(this);
    },
    pollVote: { deleteMany: mockPollVoteDeleteMany },
    potluckClaim: { deleteMany: mockPotluckClaimDeleteMany },
    questionnaireSubmission: {
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    eventCoHost: {
      deleteMany: mockCoHostDeleteMany,
    },
    magicToken: {
      deleteMany: mockMagicTokenDeleteMany,
    },
    session: {
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: mockSessionDeleteMany,
    },
    event: {
      updateMany: mockEventUpdateMany,
    },
  },
}));

import { cancelUserDeletion, performImmediateUserDeletion } from "@/lib/account-deletion";

describe("lib/account-deletion.ts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("cancelUserDeletion", () => {
    it("resets deletionRequestedAt and deletionScheduledAt to null", async () => {
      mockUserUpdate.mockResolvedValue({});
      await cancelUserDeletion("user-123");

      expect(mockUserUpdate).toHaveBeenCalledWith({
        where: { id: "user-123" },
        data: { deletionRequestedAt: null, deletionScheduledAt: null },
      });
    });
  });

  describe("performImmediateUserDeletion", () => {
    it("anonymizes the user and deletes references", async () => {
      mockUserFindUnique.mockResolvedValue({
        id: "user-123",
        name: "Joe",
        email: "joe@example.com",
      });
      mockUserUpdate.mockResolvedValue({});

      await performImmediateUserDeletion("user-123");

      expect(mockDeleteRsvpsWithLinkedRows).toHaveBeenCalledWith(expect.anything(), {
        userId: "user-123",
      });
      expect(mockPollVoteDeleteMany).toHaveBeenCalledWith({ where: { userId: "user-123" } });
      expect(mockPotluckClaimDeleteMany).toHaveBeenCalledWith({ where: { userId: "user-123" } });
      expect(mockCoHostDeleteMany).toHaveBeenCalledWith({ where: { userId: "user-123" } });
      expect(mockMagicTokenDeleteMany).toHaveBeenCalledWith({ where: { userId: "user-123" } });
      expect(mockSessionDeleteMany).toHaveBeenCalledWith({ where: { userId: "user-123" } });
      expect(mockEventUpdateMany).toHaveBeenCalledWith({
        where: { hostId: "user-123" },
        data: { hostId: "system" },
      });
      expect(mockUserUpdate).toHaveBeenCalledWith({
        where: { id: "user-123" },
        data: {
          email: null,
          phone: null,
          name: "Deleted User",
          avatarUrl: null,
          role: "GUEST",
          deletionRequestedAt: null,
          deletionScheduledAt: null,
        },
      });
    });
  });
});
