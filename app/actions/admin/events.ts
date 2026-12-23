"use server";

import { revalidatePath } from "next/cache";
import { ADMIN_PAGE_SIZE, adminPageSchema } from "@/lib/admin-pagination";
import { assertAdmin } from "@/lib/auth-guards";
import { db } from "@/lib/db";
import { releaseUpload } from "@/lib/uploads";

export async function getAdminStats() {
  await assertAdmin();

  const [totalUsers, totalEvents, totalRsvps, totalCheckIns, totalInviteCodes] = await Promise.all([
    db.user.count(),
    db.event.count(),
    db.rSVP.count(),
    db.checkIn.count(),
    db.hostInviteCode.count(),
  ]);

  return {
    totalUsers,
    totalEvents,
    totalRsvps,
    totalCheckIns,
    totalInviteCodes,
  };
}

export async function getAdminEvents(query: string = "", page = 1) {
  page = adminPageSchema.parse(page);
  await assertAdmin();

  const trimmedQuery = query.trim();

  const events = await db.event.findMany({
    where: trimmedQuery
      ? {
          OR: [
            { title: { contains: trimmedQuery, mode: "insensitive" } },
            { slug: { contains: trimmedQuery, mode: "insensitive" } },
            { host: { name: { contains: trimmedQuery, mode: "insensitive" } } },
            { host: { email: { contains: trimmedQuery, mode: "insensitive" } } },
          ],
        }
      : {},
    orderBy: [{ startAt: "desc" }, { id: "asc" }],
    skip: (page - 1) * ADMIN_PAGE_SIZE,
    take: ADMIN_PAGE_SIZE + 1,
    include: {
      host: {
        select: {
          name: true,
          email: true,
        },
      },
      _count: {
        select: {
          rsvps: true,
        },
      },
    },
  });

  return {
    page,
    hasMore: events.length > ADMIN_PAGE_SIZE,
    items: events
      .slice(0, ADMIN_PAGE_SIZE)
      // Prisma reads hosts in a second query. An event deleted with its host in
      // between comes back without one, whatever the type says: leave it out.
      .filter((e) => e.host)
      .map((e) => ({
        id: e.id,
        title: e.title,
        slug: e.slug,
        startAt: e.startAt,
        status: e.status,
        visibility: e.visibility,
        rsvpEnabled: e.rsvpEnabled,
        hostName: e.host.name ?? e.host.email?.split("@")[0] ?? "Unknown",
        hostEmail: e.host.email ?? "",
        rsvpCount: e._count.rsvps,
      })),
  };
}

export async function deleteEventAdmin(eventId: string) {
  await assertAdmin();

  const event = await db.event.delete({ where: { id: eventId }, include: { theme: true } });
  await releaseUpload(event.theme?.coverImageUrl);

  revalidatePath("/admin");
  return { success: true };
}
