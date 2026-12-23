// Root cause: Prisma reads events and their hosts in separate queries. When an event
// and its host were deleted in between, host was null and the whole admin page failed
// with "Cannot read properties of null (reading 'name')".
import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ events: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: { event: { findMany: m.events } } }));
vi.mock("@/lib/auth-guards", () => ({ assertAdmin: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
import { getAdminEvents } from "@/app/actions/admin";
import { ADMIN_PAGE_SIZE } from "@/lib/admin-pagination";

const event = (id: string, host: { name: string | null; email: string | null } | null) => ({
  id,
  title: id,
  slug: id,
  startAt: new Date(0),
  status: "PUBLISHED",
  visibility: "PUBLIC",
  rsvpEnabled: true,
  host,
  _count: { rsvps: 0 },
});
const host = { name: "Host", email: "host@example.com" };
beforeEach(() => m.events.mockReset());

it("leaves out an event deleted while the list loads and keeps the others", async () => {
  m.events.mockResolvedValue([event("a", host), event("gone", null), event("b", host)]);
  const result = await getAdminEvents();
  expect(result.items.map((item) => item.id)).toEqual(["a", "b"]);
  expect(result.hasMore).toBe(false);
});

it("still offers the next page when an event on a full page is left out", async () => {
  m.events.mockResolvedValue(
    Array.from({ length: ADMIN_PAGE_SIZE + 1 }, (_, i) => event(String(i), i === 0 ? null : host))
  );
  const result = await getAdminEvents();
  expect(result.items).toHaveLength(ADMIN_PAGE_SIZE - 1);
  // The extra row only signals another page; it must not fill the gap here and repeat there.
  expect(result.items.at(-1)?.id).toBe(String(ADMIN_PAGE_SIZE - 1));
  expect(result.hasMore).toBe(true);
});

it("keeps an event whose host has neither a name nor an email", async () => {
  m.events.mockResolvedValue([event("a", { name: null, email: null })]);
  expect((await getAdminEvents()).items).toMatchObject([{ hostName: "Unknown", hostEmail: "" }]);
});
