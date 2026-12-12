// Root cause: visiting a change URL used to change credentials and create a session.
import { it, expect, vi } from "vitest";
import { GET } from "@/app/auth/verify-change/route";
const write = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db", () => ({
  db: { magicToken: { updateMany: write }, session: { create: write }, user: { update: write } },
}));
it("retires legacy links without creating a session or changing contacts", () => {
  const res = GET();
  expect(new URL(res.headers.get("location")!).pathname).toBe("/profile");
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  expect(res.cookies.getAll()).toEqual([]);
  expect(write).not.toHaveBeenCalled();
});
