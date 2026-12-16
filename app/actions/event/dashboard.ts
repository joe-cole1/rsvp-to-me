"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { projectActivityForViewer } from "@/lib/guestList";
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

type CoHostQueryItem = {
  displayName?: string | null;
  user?: {
    id: string;
    name: string | null;
    email: string | null;
    avatarUrl: string | null;
  } | null;
  userId?: string;
};

export async function getDashboardEvents(): Promise<DashboardEvent[]> {
  const session = await getSession();
  if (!session) return [];

  const events = await db.event.findMany({
    where: {
      status: { not: "DELETED" },
      OR: [{ hostId: session.userId }, { coHosts: { some: { userId: session.userId } } }],
    },
    include: {
      theme: {
        select: { gradientFrom: true, gradientTo: true, accentColor: true, coverImageUrl: true },
      },
      rsvps: { select: { status: true, approved: true } },
      coHosts: {
        select: {
          displayName: true,
          user: {
            select: {
              id: true,
              name: true,
              email: true,
              avatarUrl: true,
            },
          },
        },
      },
      host: { select: { name: true, email: true, avatarUrl: true } },
      _count: {
        select: { comments: true },
      },
    },
    orderBy: { startAt: "desc" },
  });

  return events.map((e) => {
    const going = e.rsvps.filter(
      (r: { status: string; approved: boolean }) => r.approved && r.status === "GOING"
    ).length;
    const maybe = e.rsvps.filter(
      (r: { status: string; approved: boolean }) => r.approved && r.status === "MAYBE"
    ).length;
    const pending = e.rsvps.filter(
      (r: { status: string; approved: boolean }) => !r.approved
    ).length;
    return {
      id: e.id,
      slug: e.slug,
      title: e.title,
      startAt: e.startAt,
      timezone: e.timezone,
      status: e.status,
      rsvpEnabled: e.rsvpEnabled,
      theme: e.theme,
      going,
      maybe,
      pending,
      isCohost: e.hostId !== session.userId,
      host: e.host,
      coHosts: e.coHosts
        ? (e.coHosts
            .map((ch: CoHostQueryItem) => {
              const u = ch.user;
              if (!u) {
                return ch.userId
                  ? { id: ch.userId, name: ch.displayName || null, email: null, avatarUrl: null }
                  : null;
              }
              return {
                id: u.id,
                name: ch.displayName || u.name || (u.email ? u.email.split("@")[0] : "Co-host"),
                email: u.email || null,
                avatarUrl: u.avatarUrl,
              };
            })
            .filter(Boolean) as {
            id: string;
            name: string | null;
            email: string | null;
            avatarUrl: string | null;
          }[])
        : [],
      commentCount: e._count?.comments ?? 0,
      rsvpDeadline: e.rsvpDeadline,
      hostDisplayName: e.hostDisplayName,
    };
  });
}

export async function getDashboardInvites(): Promise<DashboardInvite[]> {
  const session = await getSession();
  if (!session) return [];

  const rsvps = await db.rSVP.findMany({
    where: {
      userId: session.userId,
      // Exclude events they host themselves or events that have RSVPs disabled
      event: {
        hostId: { not: session.userId },
        rsvpEnabled: true,
      },
    },
    include: {
      event: {
        include: {
          theme: {
            select: {
              gradientFrom: true,
              gradientTo: true,
              accentColor: true,
              coverImageUrl: true,
            },
          },
          rsvps: { select: { status: true, approved: true } },
          host: { select: { name: true, email: true, avatarUrl: true } },
          coHosts: {
            select: {
              displayName: true,
              user: {
                select: {
                  id: true,
                  name: true,
                  email: true,
                  avatarUrl: true,
                },
              },
            },
          },
          _count: {
            select: { comments: true },
          },
        },
      },
    },
    orderBy: { event: { startAt: "desc" } },
  });

  return rsvps.map((r) => {
    const e = r.event;
    const going = e.rsvps.filter(
      (rv: { status: string; approved: boolean }) => rv.approved && rv.status === "GOING"
    ).length;
    const maybe = e.rsvps.filter(
      (rv: { status: string; approved: boolean }) => rv.approved && rv.status === "MAYBE"
    ).length;
    const pending = e.rsvps.filter(
      (rv: { status: string; approved: boolean }) => !rv.approved
    ).length;

    // Check if the current user is a co-host of this event
    const isCohost = e.coHosts
      ? e.coHosts.some(
          (ch: CoHostQueryItem) => ch.user?.id === session.userId || ch.userId === session.userId
        )
      : false;

    return {
      id: e.id,
      slug: e.slug,
      title: e.title,
      startAt: e.startAt,
      timezone: e.timezone,
      status: e.status,
      rsvpEnabled: e.rsvpEnabled,
      theme: e.theme,
      going,
      maybe,
      pending,
      isCohost,
      host: e.host,
      coHosts: e.coHosts
        ? (e.coHosts
            .map((ch: CoHostQueryItem) => {
              const u = ch.user;
              if (!u) {
                return ch.userId
                  ? { id: ch.userId, name: ch.displayName || null, email: null, avatarUrl: null }
                  : null;
              }
              return {
                id: u.id,
                name: ch.displayName || u.name || (u.email ? u.email.split("@")[0] : "Co-host"),
                email: u.email || null,
                avatarUrl: u.avatarUrl,
              };
            })
            .filter(Boolean) as {
            id: string;
            name: string | null;
            email: string | null;
            avatarUrl: string | null;
          }[])
        : [],
      commentCount: e._count?.comments ?? 0,
      userRsvpStatus: r.status,
      userRsvpEditToken: r.editToken,
      rsvpDeadline: e.rsvpDeadline,
      hostDisplayName: e.hostDisplayName,
    };
  });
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
        { rsvps: { some: { userId: session.userId } } },
      ],
    },
    select: { id: true, hostId: true, guestListVis: true, coHosts: { select: { userId: true } } },
  });

  const authorisedIds = authorised.map((e) => e.id);
  if (authorisedIds.length === 0) return [];

  const activities = await db.activityEvent.findMany({
    where: {
      eventId: { in: authorisedIds },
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
    const event = authorised.find((candidate) => candidate.id === activity.eventId)!;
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
