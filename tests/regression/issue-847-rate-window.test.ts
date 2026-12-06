// #847 root cause: read/upsert/update races reset or over-admit a rate window.
// The atomic PostgreSQL ON CONFLICT statement must preserve a live window's
// expireAt instead of refreshing it on active hits.
import { expect, it, vi } from "vitest";
const mockQueryRaw = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({
  db: { $queryRaw: mockQueryRaw, rateLimit: { deleteMany: vi.fn() } },
}));
import { rateLimit } from "@/lib/rateLimit";

it("uses conditional expireAt preservation atomically in PostgreSQL, preserving a live window", async () => {
  const expireAt = new Date(Date.now() + 60_000);
  mockQueryRaw.mockResolvedValue([{ points: 2, expireAt }]);
  const result = await rateLimit("issue-847", 5, 60);
  expect(result).toEqual({
    success: true,
    limit: 5,
    remaining: 3,
    reset: expireAt,
  });
  expect(mockQueryRaw).toHaveBeenCalledOnce();
  const [template] = mockQueryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
  const sql = template.join("");
  expect(sql).toContain('ON CONFLICT ("key") DO UPDATE SET');
  expect(sql).toContain(
    'WHEN "RateLimit"."expireAt" <= CURRENT_TIMESTAMP THEN EXCLUDED."expireAt"'
  );
  expect(sql).toContain('ELSE "RateLimit"."expireAt"');
});
