import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockQueryRaw, mockDeleteMany } = vi.hoisted(() => ({
  mockQueryRaw: vi.fn(),
  mockDeleteMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    $queryRaw: mockQueryRaw,
    rateLimit: { deleteMany: mockDeleteMany },
  },
}));

import { rateLimit, cleanupRateLimits } from "@/lib/rateLimit";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("rateLimit", () => {
  it.each([
    [1, true, 4],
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
  it("calls db.rateLimit.deleteMany with expireAt < now", async () => {
    mockDeleteMany.mockResolvedValue({ count: 1 });
    await cleanupRateLimits();
    expect(mockDeleteMany).toHaveBeenCalledWith({
      where: { expireAt: { lt: expect.any(Date) } },
    });
  });

  it("does not throw when deleteMany fails (silently caught)", async () => {
    mockDeleteMany.mockRejectedValue(new Error("DB error"));
    await expect(cleanupRateLimits()).resolves.not.toThrow();
  });
});
