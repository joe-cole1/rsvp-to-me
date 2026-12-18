// #850 root cause: comment activity stores a body preview independently of
// Comment. Moderation must not leave that duplicate text in serialized pages.
import { expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ event: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/db", () => ({ db: { event: { findUnique: m.event } } }));
import { getEventPageData } from "@/app/e/[slug]/event-page-data";
it("excludes redundant comment previews at the shared event read boundary", async () => {
  await getEventPageData("party");
  expect(m.event).toHaveBeenCalledWith(
    expect.objectContaining({
      include: expect.objectContaining({
        activityEvents: expect.objectContaining({ where: { type: { not: "comment_new" } } }),
      }),
    })
  );
});
