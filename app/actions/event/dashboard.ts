"use server";

import { revalidatePath } from "next/cache";
import type { Prisma } from "@/app/generated/prisma/client";
import { db } from "@/lib/db";
import { projectActivityForViewer } from "@/lib/guestList";
import { publicName } from "@/lib/public-name";
import { claimable, verifiedContacts } from "@/lib/login-claims";
import { lockAccount } from "@/lib/login-methods";
import { getSession } from "@/lib/session";
import { assertHostOrCohost } from "./shared";
import type { DashboardActivity, DashboardEvent, DashboardInvite } from "./types";

export async function claimInvite(id: string) {
  const session = await getSession();
  if (!session?.sessionId) return;
  await db.$transaction(async (tx) => {
    await lockAccount(tx, session.userId);
    if (
      !(await tx.session.findFirst({
        where: { id: session.sessionId, userId: session.userId, expiresAt: { gt: new Date() } },
      }))
    )
      return;
    await claimable(tx, session.userId, await verifiedContacts(tx, session.userId), true, id);
  });
  revalidatePath("/dashboard");
}
export async function availableClaims() {
  const session = await getSession();
  return session ? claimable(db, session.userId, await verifiedContacts(db, session.userId)) : [];
}

// ── Dashboard ──────────────────────────────────────────────────────────────────

const CARD_INCLUDE = {
  theme: {
    select: { gradientFrom: true, gradientTo: true, accentColor: true, coverImageUrl: true },
  },
  host: { select: { name: true, email: true, avatarUrl: true } },
  coHosts: {
    select: {
      displayName: true,
      user: { select: { id: true, name: true, email: true, avatarUrl: true } },
    },
  },
  _count: { select: { comments: true } },
} satisfies Prisma.EventInclude;

type CardEvent = Prisma.EventGetPayload<{ include: typeof CARD_INCLUDE }>;

/** Dashboard cards for events the caller hosts, co-hosts or is invited to, in order. */
async function toDashboardEvents(events: CardEvent[], userId: string): Promise<DashboardEvent[]> {
  if (events.length === 0) return [];
  const groups = await db.rSVP.groupBy({
    by: ["eventId", "status", "approved"],
    where: { eventId: { in: events.map((e) => e.id) } },
    _count: { _all: true },
  });
  const counts = new Map(events.map((e) => [e.id, { going: 0, maybe: 0, pending: 0 }]));
  for (const { eventId, status, approved, _count } of groups) {
    const count = counts.get(eventId);
    if (!count) continue;
    if (!approved) count.pending += _count._all;
    else if (status === "GOING") count.going += _count._all;
    else if (status === "MAYBE") count.maybe += _count._all;
  }
  return events.map((e) => ({
    id: e.id,
    slug: e.slug,
    title: e.title,
    startAt: e.startAt,
    timezone: e.timezone,
    status: e.status,
    rsvpEnabled: e.rsvpEnabled,
    theme: e.theme,
    ...counts.get(e.id)!,
    isCohost: e.hostId !== userId && e.coHosts.some(({ user }) => user.id === userId),
    // Names only: guests read these cards too, so no address leaves the server.
    host: { name: publicName(e.host, null), avatarUrl: e.host?.avatarUrl ?? null },
    coHosts: e.coHosts.map(({ displayName, user }) => ({
      id: user.id,
      name: displayName || publicName(user, null),
      avatarUrl: user.avatarUrl,
    })),
    commentCount: e._count.comments,
    rsvpDeadline: e.rsvpDeadline,
    hostDisplayName: e.hostDisplayName,
  }));
}

export async function getDashboardEvents(): Promise<DashboardEvent[]> {
  const session = await getSession();
  if (!session) return [];

  const events = await db.event.findMany({
    where: {
      status: { not: "DELETED" },
      OR: [{ hostId: session.userId }, { coHosts: { some: { userId: session.userId } } }],
    },
    include: CARD_INCLUDE,
    orderBy: { startAt: "desc" },
  });
  return toDashboardEvents(events, session.userId);
}

export async function getDashboardInvites(): Promise<DashboardInvite[]> {
  const session = await getSession();
  if (!session) return [];

  const rsvps = await db.rSVP.findMany({
    where: {
      userId: session.userId,
      // Exclude events they host themselves, drafts, deleted events, or RSVPs-disabled events
      event: {
        hostId: { not: session.userId },
        rsvpEnabled: true,
        status: { notIn: ["DRAFT", "DELETED"] },
      },
    },
    select: { status: true, editToken: true, event: { include: CARD_INCLUDE } },
    orderBy: { event: { startAt: "desc" } },
  });
  const events = await toDashboardEvents(
    rsvps.map((r) => r.event),
    session.userId
  );
  return events.map((event, i) => ({
    ...event,
    userRsvpStatus: rsvps[i].status,
    userRsvpEditToken: rsvps[i].editToken,
  }));
}

export async function getDashboardActivity(eventIds: string[]): Promise<DashboardActivity[]> {
  const session = await getSession();
  if (!session || eventIds.length === 0) return [];

  // SEC-1: restrict to events the caller is actually authorised to see
  const authorised = await db.event.findMany({
    where: {
      id: { in: eventIds },
      OR: [
        { hostId: session.userId },
        { coHosts: { some: { userId: session.userId } } },
        { status: { notIn: ["DRAFT", "DELETED"] }, rsvps: { some: { userId: session.userId } } },
      ],
    },
    select: { id: true, hostId: true, guestListVis: true, coHosts: { select: { userId: true } } },
  });

  if (authorised.length === 0) return [];
  const byId = new Map(authorised.map((event) => [event.id, event]));

  const activities = await db.activityEvent.findMany({
    where: {
      eventId: { in: [...byId.keys()] },
    },
    include: {
      event: {
        select: {
          title: true,
          slug: true,
        },
      },
      // #980: the poll's current anonymity decides what guests see.
      poll: { select: { hideVoters: true } },
    },
    orderBy: {
      createdAt: "desc",
    },
  });
  return activities.flatMap((activity) => {
    const event = byId.get(activity.eventId)!;
    const row = projectActivityForViewer(activity, event.guestListVis, {
      isHost:
        event.hostId === session.userId ||
        event.coHosts.some((host) => host.userId === session.userId),
      isLoggedInGuest: true,
      hasValidToken: false,
    });
    // The event id groups and filters the dashboard feed; nothing else ships.
    return row
      ? [
          {
            ...row,
            eventId: activity.eventId,
            event: { title: activity.event.title, slug: activity.event.slug },
          },
        ]
      : [];
  });
}

export async function deleteActivityEvent(activityId: string) {
  const activity = await db.activityEvent.findUnique({
    where: { id: activityId },
    select: { eventId: true },
  });
  if (!activity) return { success: false };
  await assertHostOrCohost(activity.eventId);
  await db.activityEvent.delete({ where: { id: activityId } });
  return { success: true };
}
