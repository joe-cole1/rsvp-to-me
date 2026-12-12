vi.mock("@/lib/uploads", async () => {
  const { db } = await import("@/lib/db");
  return {
    withUploadLock: async (fn: (tx: typeof db) => Promise<unknown>) => fn(db),
    assertUploadExists: vi.fn().mockResolvedValue(undefined),
    releaseUpload: vi.fn().mockResolvedValue(undefined),
  };
});
vi.mock("@/lib/rateLimit", () => ({ rateLimit: vi.fn(async () => ({ success: true })) }));
import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the request-locale boundary; translation rendering remains the real English ICU catalog.
vi.mock("@/i18n/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/i18n/server")>();
  return {
    ...actual,
    getRequestLocale: async () => mockRequestLocale(),
    getRequestTranslator: () => actual.getTranslator("en-US"),
  };
});

const mockRequestLocale = vi.hoisted(() => vi.fn(() => "en-US"));

const {
  mockUserFindUnique,
  mockUserUpdate,
  mockMagicTokenCreate,
  mockMagicTokenUpdateMany,
  mockGetSession,
  mockSendMagicLinkEmail,
  mockSendMagicLinkSms,
  mockUserFindFirst,
  mockCancelUserDeletion,
  mockScheduleUserDeletion,
} = vi.hoisted(() => ({
  mockUserFindUnique: vi.fn(),
  mockUserUpdate: vi.fn(),
  mockMagicTokenCreate: vi.fn(),
  mockMagicTokenUpdateMany: vi.fn(),
  mockGetSession: vi.fn(),
  mockSendMagicLinkEmail: vi.fn().mockResolvedValue(undefined),
  mockSendMagicLinkSms: vi.fn().mockResolvedValue(undefined),
  mockUserFindFirst: vi.fn(),
  mockCancelUserDeletion: vi.fn(),
  mockScheduleUserDeletion: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    user: {
      findUnique: mockUserFindUnique,
      findUniqueOrThrow: mockUserFindUnique,
      update: mockUserUpdate,
      findFirst: mockUserFindFirst,
    },
    magicToken: {
      create: mockMagicTokenCreate,
      updateMany: mockMagicTokenUpdateMany,
    },
  },
}));

vi.mock("@/lib/session", () => ({ getSession: mockGetSession }));
vi.mock("@/lib/email", () => ({ sendMagicLinkEmail: mockSendMagicLinkEmail }));
vi.mock("@/lib/sms", () => ({ sendMagicLinkSms: mockSendMagicLinkSms }));
vi.mock("@/lib/account-deletion", () => ({
  scheduleUserDeletion: mockScheduleUserDeletion,
  cancelUserDeletion: mockCancelUserDeletion,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import {
  updateProfileSettings,
  getUserProfile,
  cancelMyAccountDeletion,
} from "@/app/actions/profile";

describe("app/actions/profile.ts", () => {
  const USER_ID = "user-123";
  const USER_EMAIL = "user@example.com";
  const USER_PHONE = "+15555555555";

  beforeEach(() => {
    vi.clearAllMocks();
    mockRequestLocale.mockReturnValue("en-US");
  });

  describe("updateProfileSettings", () => {
    it("throws error if unauthorized", async () => {
      mockGetSession.mockResolvedValue(null);
      await expect(updateProfileSettings({ name: "New Name" })).rejects.toThrow("Unauthorized");
    });

    it("updates name and avatar immediately", async () => {
      mockGetSession.mockResolvedValue({ userId: USER_ID, email: USER_EMAIL, role: "HOST" });
      mockUserFindUnique.mockResolvedValue({
        id: USER_ID,
        name: "Old Name",
        email: USER_EMAIL,
        phone: USER_PHONE,
      });

      const res = await updateProfileSettings({
        name: "New Name",
        avatarUrl: "/api/uploads/12345678-1234-4123-8123-123456789abc.jpg",
      });

      expect(res.success).toBe(true);
      expect(mockUserUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: USER_ID },
          data: {
            name: "New Name",
            avatarUrl: "/api/uploads/12345678-1234-4123-8123-123456789abc.jpg",
          },
        })
      );
    });

    it.each([{ email: "changed@example.test" }, { phone: "+15555550110" }])(
      "does not allow bypassing the identity check via profile fields %o",
      async (data) => {
        mockGetSession.mockResolvedValue({ userId: "me" });
        mockUserFindUnique.mockResolvedValue({ id: "me" });
        expect(await updateProfileSettings({ name: "Updated", ...data })).toEqual({
          success: true,
          messages: [],
        });
        expect(mockUserUpdate).toHaveBeenCalledWith({
          where: { id: "me" },
          data: { name: "Updated" },
        });
        expect(mockMagicTokenCreate).not.toHaveBeenCalled();
        expect(mockSendMagicLinkEmail).not.toHaveBeenCalled();
        expect(mockSendMagicLinkSms).not.toHaveBeenCalled();
      }
    );
  });
  describe("getUserProfile", () => {
    it("returns null when no session", async () => {
      mockGetSession.mockResolvedValue(null);
      const result = await getUserProfile();
      expect(result).toBeNull();
    });

    it("returns user data including notifications", async () => {
      mockGetSession.mockResolvedValue({ userId: USER_ID, email: USER_EMAIL, role: "HOST" });
      const mockUser = { id: USER_ID, name: "Joe", email: USER_EMAIL, phone: null, role: "HOST" };
      mockUserFindUnique.mockResolvedValue(mockUser);

      const result = await getUserProfile();
      expect(result).toEqual(mockUser);
    });
  });

  describe("cancelMyAccountDeletion", () => {
    it("throws error if unauthorized", async () => {
      mockGetSession.mockResolvedValue(null);
      await expect(cancelMyAccountDeletion()).rejects.toThrow("Unauthorized");
    });

    it("cancels account deletion for the current user", async () => {
      mockGetSession.mockResolvedValue({ userId: USER_ID, email: USER_EMAIL, role: "HOST" });
      mockCancelUserDeletion.mockResolvedValue(undefined);

      const res = await cancelMyAccountDeletion();

      expect(res.success).toBe(true);
      expect(mockCancelUserDeletion).toHaveBeenCalledWith(USER_ID);
    });
  });
});
