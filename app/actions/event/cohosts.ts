"use server";

import { eventActionMessage } from "./localization";

import { resolveRecipientGroups } from "@/emails/recipients";
import { getEventFallbackLocale } from "@/i18n/event-locale";
import { getTranslator } from "@/i18n/server";

import { revalidatePath } from "next/cache";
import { CoHostEmailSchema } from "@/lib/schemas";
import { rateLimit } from "@/lib/rateLimit";
import { randomBytes } from "crypto";
import { db } from "@/lib/db";
import { getSession } from "@/lib/session";
import { hashToken } from "@/lib/hash";
import { lockAccount } from "@/lib/login-methods";
import { sendCoHostInviteEmail } from "@/lib/email";
import { assertHost, assertHostOrCohost } from "./shared";
import { assertCaptcha } from "@/lib/captcha";

// ── Co-hosts ──────────────────────────────────────────────────────────────────

export async function addCoHost(eventId: string, email: string, captchaToken?: string | null) {
  await assertHost(eventId);
  await assertCaptcha("cohost_manage", captchaToken);
  const session = await getSession();

  const normalizedEmail = CoHostEmailSchema.parse(email);
  if (
    !(await rateLimit(`cohost:${eventId}:${session!.userId}`, 10, 3600)).success ||
    !(await rateLimit(`cohost:recipient:${hashToken(normalizedEmail)}`, 5, 3600)).success
  ) {
    return { success: false, error: await eventActionMessage("forbidden") };
  }

  // Check if they are inviting themselves
  if (normalizedEmail === session?.email?.toLowerCase().trim()) {
    return { success: false, error: await eventActionMessage("alreadyHost") };
  }

  // Fetch full event info for sending email
  const event = await db.event.findUnique({
    where: { id: eventId },
    include: {
      host: { select: { name: true } },
      theme: true,
      coHosts: { include: { user: { select: { email: true } } } },
    },
  });
  if (!event) return { success: false, error: await eventActionMessage("eventNotFound") };

  // Check if already a co-host
  const alreadyCohost = event.coHosts.some(
    (ch) => ch.user.email?.toLowerCase().trim() === normalizedEmail
  );
  if (alreadyCohost) {
    return { success: false, error: await eventActionMessage("alreadyCohost") };
  }

  // Check if already invited
  const existingInvite = await db.coHostInvitation.findFirst({
    where: { eventId, email: normalizedEmail },
  });
  if (existingInvite) {
    return { success: false, error: await eventActionMessage("alreadyInvited") };
  }

  // Do not reserve the email before the recipient chooses an account.
  // Create co-host invitation
  const token = randomBytes(32).toString("hex");
  const hashedToken = hashToken(token);
  const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000); // 48 hours

  const invite = await db.coHostInvitation.create({
    data: {
      eventId,
      email: normalizedEmail,
      token: hashedToken,
      expiresAt,
    },
  });

  const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
  const inviteUrl = `${APP_URL}/auth/verify-cohost?token=${token}`;

  const fallbackLocale = await getEventFallbackLocale(eventId);
  const groups = await resolveRecipientGroups([normalizedEmail], "email", fallbackLocale);
  const locale = groups.keys().next().value ?? fallbackLocale;
  const t = await getTranslator(locale);
  await sendCoHostInviteEmail(normalizedEmail, {
    locale,
    hostName: event.host.name ?? t("Email.yourHost"),
    eventTitle: event.title,
    eventSlug: event.slug,
    startAt: event.startAt,
    endAt: event.endAt,
    timezone: event.timezone,
    locationType: event.locationType,
    locationName: event.locationName,
    locationAddress: event.locationAddress,
    virtualUrl: event.virtualUrl,
    inviteUrl,
    theme: event.theme,
  });

  revalidatePath(`/e/${event.slug}/settings`);
  return { success: true, invitationId: invite.id, email: normalizedEmail, invited: true };
}

export async function removeCoHost(cohostId: string) {
  const session = await getSession();
  if (!session || !session.sessionId) throw new Error(await eventActionMessage("unauthorized"));
  const sessionId = session.sessionId;
  const cohost = await db.eventCoHost.findUnique({
    where: { id: cohostId },
    select: { userId: true, eventId: true, event: { select: { hostId: true, slug: true } } },
  });
  if (!cohost) throw new Error(await eventActionMessage("forbidden"));

  if (session.userId !== cohost.userId) {
    await assertHost(cohost.eventId);
  }
  const [unauthorizedMsg, forbiddenMsg] = await Promise.all([
    eventActionMessage("unauthorized"),
    eventActionMessage("forbidden"),
  ]);
  await db.$transaction(async (tx) => {
    // Lock target, event owner, and caller in sorted order to match saveEventDates()
    // and serialize co-host removal with deletion, demotion, and revocation (#1032).
    for (const accountId of [
      ...new Set([cohost.userId, cohost.event.hostId, session.userId]),
    ].sort()) {
      await lockAccount(tx, accountId);
    }
    const now = new Date();
    const [activeSession, liveCohost, actor] = await Promise.all([
      tx.session.findUnique({
        where: { id: sessionId },
        select: { userId: true, expiresAt: true },
      }),
      tx.eventCoHost.findUnique({
        where: { id: cohostId },
        select: { userId: true, eventId: true, event: { select: { hostId: true } } },
      }),
      tx.user.findUnique({
        where: { id: session.userId },
        select: { role: true, deletedAt: true },
      }),
    ]);
    if (
      !activeSession ||
      activeSession.userId !== session.userId ||
      activeSession.expiresAt <= now
    ) {
      throw new Error(unauthorizedMsg);
    }
    if (!liveCohost) throw new Error(forbiddenMsg);
    const isSelf = liveCohost.userId === session.userId;
    const isOwner = liveCohost.event.hostId === session.userId;
    const isAdmin = actor?.role === "ADMIN";
    if (!actor || actor.deletedAt !== null || (!isSelf && !isOwner && !isAdmin)) {
      throw new Error(forbiddenMsg);
    }
    // Delete notificationSettings before eventCoHost to match deleteEvent()'s lock order (#1032).
    // Use deleteMany so a concurrent deleteEvent() completing first avoids P2025.
    await tx.notificationSettings.deleteMany({
      where: { eventId: liveCohost.eventId, userId: liveCohost.userId },
    });
    await tx.eventCoHost.deleteMany({ where: { id: cohostId } });
  });
  revalidatePath(`/e/${cohost.event.slug}/settings`);
}

export async function updateCoHostDisplayName(
  cohostId: string,
  displayName: string | null,
  captchaToken?: string | null
) {
  const cohost = await db.eventCoHost.findUnique({
    where: { id: cohostId },
    select: { userId: true, eventId: true, event: { select: { slug: true } } },
  });
  if (!cohost) throw new Error(await eventActionMessage("forbidden"));
  await assertCaptcha("cohost_manage", captchaToken);

  const session = await getSession();
  const isSelf = session && session.userId === cohost.userId;
  if (!isSelf) {
    await assertHost(cohost.eventId);
  }
  await db.eventCoHost.update({
    where: { id: cohostId },
    data: { displayName: displayName ? displayName.trim() : null },
  });
  revalidatePath(`/e/${cohost.event.slug}/settings`);
  return { success: true };
}

export async function cancelCoHostInvitation(invitationId: string) {
  const invite = await db.coHostInvitation.findUnique({
    where: { id: invitationId },
    include: { event: { select: { slug: true } } },
  });
  if (!invite) throw new Error(await eventActionMessage("forbidden"));
  await assertHost(invite.eventId);
  await db.coHostInvitation.delete({ where: { id: invitationId } });
  revalidatePath(`/e/${invite.event.slug}/settings`);
  return { success: true };
}

export async function getPendingCoHostInvitations(eventId: string) {
  await assertHostOrCohost(eventId);
  const invites = await db.coHostInvitation.findMany({
    where: { eventId, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "asc" },
  });
  return invites;
}
