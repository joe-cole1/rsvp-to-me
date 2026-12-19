import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockQueryRaw, mockExecuteRaw } = vi.hoisted(() => ({
  mockQueryRaw: vi.fn(),
  mockExecuteRaw: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    $queryRaw: mockQueryRaw,
    $executeRaw: mockExecuteRaw,
  },
}));

import { rateLimit, cleanupRateLimits } from "@/lib/rateLimit";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("rateLimit", () => {
  it.each([
    [1, true, 4],
    [2, true, 3], // #847: the second hit must still take one database round trip.
    [3, true, 2],
    [5, true, 0],
    [6, false, 0],
  ])("returns the atomic DB result at %i points", async (points, success, remaining) => {
    const expireAt = new Date(Date.now() + 60000);
    mockQueryRaw.mockResolvedValue([{ points, expireAt }]);
    expect(await rateLimit("k-1", 5, 60)).toEqual({
      success,
      limit: 5,
      remaining,
      reset: expireAt,
    });
    expect(mockQueryRaw).toHaveBeenCalledOnce();
  });
});

describe("cleanupRateLimits", () => {
  it("deletes expired windows using PostgreSQL CURRENT_TIMESTAMP", async () => {
    mockExecuteRaw.mockResolvedValue(1);
    await cleanupRateLimits();
    expect(mockExecuteRaw).toHaveBeenCalledOnce();
  });

  it("does not throw when $executeRaw fails (silently caught)", async () => {
    mockExecuteRaw.mockRejectedValue(new Error("DB error"));
    await expect(cleanupRateLimits()).resolves.not.toThrow();
  });
});
