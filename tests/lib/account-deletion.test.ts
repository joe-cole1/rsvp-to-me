vi.mock("@/lib/uploads", () => ({
  releaseUpload: vi.fn().mockResolvedValue(undefined),
  releaseAccountUploads: vi.fn().mockResolvedValue(undefined),
}));
// #969, #982: guest RSVPs are deleted, and their poll votes and potluck claims cascade.
const { mockRsvpDeleteMany } = vi.hoisted(() => ({
  mockRsvpDeleteMany: vi.fn().mockResolvedValue({ count: 0 }),
}));
import { describe, it, expect, vi, beforeEach } from "vitest";

const {
  mockUserUpdate,
  mockUserUpdateMany,
  mockUserFindUnique,
  mockEventCount,
  mockExecuteRaw,
  mockPollVoteDeleteMany,
  mockPotluckClaimDeleteMany,
  mockCoHostDeleteMany,
  mockMagicTokenDeleteMany,
  mockSessionDeleteMany,
  mockEventUpdateMany,
} = vi.hoisted(() => ({
  mockUserUpdate: vi.fn(),
  mockUserUpdateMany: vi.fn(),
  mockUserFindUnique: vi.fn(),
  mockEventCount: vi.fn(),
  mockExecuteRaw: vi.fn(),
  mockPollVoteDeleteMany: vi.fn(),
  mockPotluckClaimDeleteMany: vi.fn(),
  mockCoHostDeleteMany: vi.fn(),
  mockMagicTokenDeleteMany: vi.fn(),
  mockSessionDeleteMany: vi.fn(),
  mockEventUpdateMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    $executeRaw: mockExecuteRaw,
    notificationSettings: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    notificationConnection: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    notificationChallenge: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    notificationBinding: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    user: {
      upsert: vi.fn().mockResolvedValue({}),
      update: mockUserUpdate,
      updateMany: mockUserUpdateMany,
      findUnique: mockUserFindUnique,
    },
    async $transaction(action: (client: unknown) => Promise<unknown>) {
      return action(this);
    },
    rSVP: { deleteMany: mockRsvpDeleteMany },
    pollVote: { deleteMany: mockPollVoteDeleteMany },
    potluckClaim: { deleteMany: mockPotluckClaimDeleteMany },
    questionnaireSubmission: {
      deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    eventCoHost: {
      deleteMany: mockCoHostDeleteMany,
    },
    welcomeReference: { deleteMany: vi.fn() },
    authTransaction: { deleteMany: vi.fn() },
    authFailure: { deleteMany: vi.fn() },
    adminRecoveryCode: { deleteMany: vi.fn() },
    signInMethod: { deleteMany: vi.fn() },
    magicToken: {
      deleteMany: mockMagicTokenDeleteMany,
    },
    session: {
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: mockSessionDeleteMany,
    },
    event: {
      count: mockEventCount,
      updateMany: mockEventUpdateMany,
    },
  },
}));

import {
  cancelUserDeletion,
  performImmediateUserDeletion,
  performScheduledUserDeletion,
} from "@/lib/account-deletion";
import { releaseAccountUploads, releaseUpload } from "@/lib/uploads";

describe("lib/account-deletion.ts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("cancelUserDeletion", () => {
    it("acquires the account lock and clears deletion schedule only when deletedAt is null", async () => {
      mockUserUpdateMany.mockResolvedValue({ count: 1 });
      await expect(cancelUserDeletion("user-123")).resolves.toBe(true);

      expect(mockExecuteRaw).toHaveBeenCalled();
      expect(mockUserUpdateMany).toHaveBeenCalledWith({
        where: { id: "user-123", deletedAt: null },
        data: { deletionRequestedAt: null, deletionScheduledAt: null },
      });
    });

    it("returns false when the account has already been deleted", async () => {
      mockUserUpdateMany.mockResolvedValue({ count: 0 });
      await expect(cancelUserDeletion("user-123")).resolves.toBe(false);
    });
  });

  describe("performScheduledUserDeletion", () => {
    it("skips deletion under lock when deletionScheduledAt was cleared", async () => {
      mockUserFindUnique.mockResolvedValue({
        role: "GUEST",
        deletedAt: null,
        deletionScheduledAt: null,
        avatarUrl: "/api/uploads/avatar.png",
      });
      const result = await performScheduledUserDeletion(
        "user-123",
        new Date("2026-12-20T00:00:00Z")
      );
      expect(result).toEqual({ status: "skipped", reason: "not_due" });
      expect(mockExecuteRaw).toHaveBeenCalled();
      expect(mockRsvpDeleteMany).not.toHaveBeenCalled();
      expect(mockUserUpdate).not.toHaveBeenCalled();
      expect(releaseUpload).not.toHaveBeenCalled();
      expect(releaseAccountUploads).not.toHaveBeenCalled();
    });

    it("skips deletion under lock when an upcoming published event exists", async () => {
      const now = new Date("2026-12-20T00:00:00Z");
      mockUserFindUnique.mockResolvedValue({
        role: "HOST",
        deletedAt: null,
        deletionScheduledAt: new Date("2026-12-19T00:00:00Z"),
        avatarUrl: "/api/uploads/avatar.png",
      });
      mockEventCount.mockResolvedValue(2);
      const result = await performScheduledUserDeletion("user-123", now);
      expect(result).toEqual({ status: "skipped", reason: "upcoming_events", upcoming: 2 });
      expect(mockEventCount).toHaveBeenCalledWith({
        where: { hostId: "user-123", status: "PUBLISHED", startAt: { gt: now } },
      });
      expect(mockRsvpDeleteMany).not.toHaveBeenCalled();
      expect(mockUserUpdate).not.toHaveBeenCalled();
      expect(releaseUpload).not.toHaveBeenCalled();
      expect(releaseAccountUploads).not.toHaveBeenCalled();
    });

    it("deletes a genuinely due account with no upcoming published events", async () => {
      const now = new Date("2026-12-20T00:00:00Z");
      mockUserFindUnique.mockResolvedValue({
        role: "HOST",
        deletedAt: null,
        deletionScheduledAt: new Date("2026-12-19T00:00:00Z"),
        avatarUrl: "/api/uploads/avatar.png",
      });
      mockEventCount.mockResolvedValue(0);
      mockUserUpdate.mockResolvedValue({});
      const result = await performScheduledUserDeletion("user-123", now);
      expect(result).toEqual({ status: "deleted" });
      expect(mockRsvpDeleteMany).toHaveBeenCalledWith({ where: { userId: "user-123" } });
      expect(mockUserUpdate).toHaveBeenCalled();
      expect(releaseUpload).toHaveBeenCalledWith("/api/uploads/avatar.png");
      expect(releaseAccountUploads).toHaveBeenCalledWith("user-123");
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

      expect(mockRsvpDeleteMany).toHaveBeenCalledWith({ where: { userId: "user-123" } });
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
          whatsappNumber: null,
          name: "Deleted User",
          deletedAt: expect.any(Date),
          activatedAt: null,
          passkeyOfferedAt: null,
          preferredLocale: null,
          avatarUrl: null,
          role: "GUEST",
          deletionRequestedAt: null,
          deletionScheduledAt: null,
        },
      });
    });
  });
});
