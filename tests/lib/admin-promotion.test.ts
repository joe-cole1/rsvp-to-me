import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  mockUserCount: vi.fn(),
  mockUserUpdate: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    $transaction: vi.fn(async (run) =>
      run({
        user: { count: mocks.mockUserCount, update: mocks.mockUserUpdate },
        $executeRaw: vi.fn(),
      })
    ),
    user: {
      count: mocks.mockUserCount,
      update: mocks.mockUserUpdate,
    },
  },
}));

import { hasRealAdmin, matchesInitialAdminEmail } from "@/lib/admin-promotion";

describe("admin-promotion helpers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.INITIAL_ADMIN_EMAIL = "admin@example.com";
  });

  it("matches INITIAL_ADMIN_EMAIL case-insensitively and trims whitespace", () => {
    expect(matchesInitialAdminEmail(null)).toBe(false);
    expect(matchesInitialAdminEmail("other@example.com")).toBe(false);
    expect(matchesInitialAdminEmail(" ADMIN@EXAMPLE.COM ")).toBe(true);
    delete process.env.INITIAL_ADMIN_EMAIL;
    expect(matchesInitialAdminEmail("admin@example.com")).toBe(false);
  });

  it("excludes only the SYSTEM user when checking hasRealAdmin", async () => {
    mocks.mockUserCount.mockResolvedValue(0);
    expect(await hasRealAdmin()).toBe(false);
    expect(mocks.mockUserCount).toHaveBeenCalledWith({
      where: { role: "ADMIN", id: { not: "system" } },
    });

    mocks.mockUserCount.mockResolvedValue(1);
    expect(await hasRealAdmin()).toBe(true);
  });
});
