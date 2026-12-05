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

    it("triggers verification flow on email change", async () => {
      mockGetSession.mockResolvedValue({ userId: USER_ID, email: USER_EMAIL, role: "HOST" });
      mockUserFindUnique.mockResolvedValue({
        id: USER_ID,
        name: "Name",
        email: USER_EMAIL,
        phone: USER_PHONE,
      });

      // Mock unique checks: no existing user with new email
      mockUserFindUnique.mockImplementation(
        async (query: { where?: { email?: string; id?: string } }) => {
          if (query?.where?.email === "new@example.com") return null;
          return { id: USER_ID };
        }
      );

      const res = await updateProfileSettings({
        name: "Name",
        email: "new@example.com",
      });

      expect(res.success).toBe(true);
      expect(res.messages[0]).toContain("email address is available");
      expect(mockMagicTokenCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: USER_ID,
            type: "EMAIL_CHANGE",
            metadata: "new@example.com",
          }),
        })
      );
      expect(mockSendMagicLinkEmail).toHaveBeenCalledWith(
        "new@example.com",
        expect.stringContaining("/auth/verify-change?token="),
        "en-US"
      );
    });

    it("sends the verification in the requester's language, not only a saved one (#962)", async () => {
      // No saved account language: the request resolves to the browser choice or site default.
      mockRequestLocale.mockReturnValue("nl-NL");
      mockGetSession.mockResolvedValue({ userId: USER_ID, email: USER_EMAIL, role: "HOST" });
      mockUserFindUnique.mockImplementation(
        async (query: { where?: { email?: string; id?: string } }) =>
          query?.where?.email === "new@example.com"
            ? null
            : { id: USER_ID, email: USER_EMAIL, phone: null, preferredLocale: null }
      );

      await updateProfileSettings({ name: "Name", email: "new@example.com" });

      expect(mockSendMagicLinkEmail).toHaveBeenCalledWith(
        "new@example.com",
        expect.stringContaining("/auth/verify-change?token="),
        "nl-NL"
      );
    });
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

  describe("updateProfileSettings — phone change and duplicate rejection", () => {
    beforeEach(() => {
      mockGetSession.mockResolvedValue({ userId: USER_ID, email: USER_EMAIL, role: "HOST" });
    });

    it("creates MagicToken with type='PHONE_CHANGE' when phone changes", async () => {
      mockUserFindUnique.mockImplementation(
        async (query: { where: { id?: string; email?: string; phone?: string } }) => {
          if (query?.where?.id === USER_ID) {
            return {
              id: USER_ID,
              name: "Name",
              email: USER_EMAIL,
              phone: USER_PHONE,
            };
          }
          return null;
        }
      );
      mockMagicTokenCreate.mockResolvedValue({});

      const res = await updateProfileSettings({
        name: "Name",
        phone: "+15559876543",
      });

      expect(res.success).toBe(true);
      expect(res.messages[0]).toContain("phone number is available");
      expect(mockMagicTokenCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            userId: USER_ID,
            type: "PHONE_CHANGE",
            metadata: "+15559876543",
          }),
        })
      );
    });

    it("returns the same confirmation without sending to a taken email", async () => {
      mockUserFindUnique.mockImplementation(
        async (query: { where: { id?: string; email?: string; phone?: string } }) => {
          if (query?.where?.id === USER_ID) {
            return {
              id: USER_ID,
              name: "Name",
              email: USER_EMAIL,
              phone: USER_PHONE,
            };
          }
          if (query?.where?.email === "taken@example.com") {
            return { id: "another-user", email: "taken@example.com" };
          }
          return null;
        }
      );

      expect(
        (
          await updateProfileSettings({
            name: "Name",
            email: "taken@example.com",
          })
        ).success
      ).toBe(true);
      expect(mockMagicTokenCreate).not.toHaveBeenCalled();
    });

    it("returns the same confirmation without sending to a taken phone", async () => {
      mockUserFindUnique.mockImplementation(
        async (query: { where: { id?: string; email?: string; phone?: string } }) => {
          if (query?.where?.id === USER_ID) {
            return {
              id: USER_ID,
              name: "Name",
              email: USER_EMAIL,
              phone: USER_PHONE,
            };
          }
          if (query?.where?.phone === "+15559876543") {
            return { id: "another-user", phone: "+15559876543" };
          }
          return null;
        }
      );

      expect(
        (
          await updateProfileSettings({
            name: "Name",
            phone: "+15559876543",
          })
        ).success
      ).toBe(true);
      expect(mockMagicTokenCreate).not.toHaveBeenCalled();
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
