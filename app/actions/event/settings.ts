"use server";

import { eventActionMessage } from "./localization";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { lockAccount } from "@/lib/login-methods";
import { withUploadLock, assertUploadExists, releaseUpload } from "@/lib/uploads";
import type { BaseTheme } from "@/lib/theme";
import { isValidFontId } from "@/lib/fonts";
import {
  CUSTOM_EFFECT_ID,
  isValidEffectSource,
  isValidEffectDensity,
  isValidEffectSpeed,
  isValidEffectSize,
  isValidEffectMovement,
  isValidLibraryIconIdList,
  type StoredEffectFields,
} from "@/lib/effects";
import { areLibraryIconIdsKnown } from "@/lib/effect-catalog";
import { logActivity } from "@/lib/activity";
import { logSafe } from "@/lib/logger";
import { tzLocalToUtc } from "@/lib/utils";
import {
  SaveEventSettingsSchema,
  HttpUrlSchema,
  EventFieldSchema,
  EventLocationSchema,
  EventThemeSchema,
  EventDatesSchema,
  UploadPathSchema,
} from "@/lib/schemas";
import bcrypt from "bcryptjs";
import { getSession } from "@/lib/session";
import { assertHost, assertHostOrCohost } from "./shared";
import { assertCaptcha } from "@/lib/captcha";
import type { GuestRsvpDisplayFields } from "@/lib/guestRsvpDisplay";

// ── Inline field edits ─────────────────────────────────────────────────────────

const ALLOWED_FIELDS = new Set([
  "title",
  "description",
  "locationName",
  "locationAddress",
  "virtualUrl",
]);

export async function saveEventField(
  eventId: string,
  field: string,
  value: string,
  captchaToken?: string | null
) {
  ({ field, value } = EventFieldSchema.parse({ field, value }));
  if (!ALLOWED_FIELDS.has(field)) throw new Error(await eventActionMessage("fieldNotAllowed"));
  // SEC-36: the virtual link renders into a guest-facing <a href> — only
  // http(s) may be persisted (blocks javascript:/data: URIs).
  if (field === "virtualUrl" && value) value = HttpUrlSchema.parse(value);
  const event = await assertHostOrCohost(eventId);
  await assertCaptcha("event_edit", captchaToken);
  await db.event.update({ where: { id: eventId }, data: { [field]: value || null } });
  const fieldTypes: Record<string, string> = {
    title: "event_title",
    description: "event_description",
    locationName: "event_location",
    locationAddress: "event_location",
    virtualUrl: "event_location",
  };
  const actType = fieldTypes[field] ?? "event_field";
  const detail = (() => {
    const v = (value || "").trim();
    if (field === "title") return v ? `Title updated to "${v}"` : "Title cleared";
    if (field === "locationName") return v ? `Location updated to "${v}"` : "Location name cleared";
    if (field === "locationAddress") return v ? `Address updated to "${v}"` : "Address cleared";
    if (field === "description") return "Description updated";
    if (field === "virtualUrl") return v ? "Virtual link updated" : "Virtual link cleared";
    return "Event updated";
  })();
  logActivity(eventId, actType, detail).catch(logSafe("saveEventField"));
  revalidatePath(`/e/${event.slug}`);
}

// ── Location ───────────────────────────────────────────────────────────────────

export async function saveEventLocation(
  eventId: string,
  data: {
    locationType: "PHYSICAL" | "VIRTUAL" | "TBD";
    locationName: string | null;
    locationAddress: string | null;
    virtualUrl: string | null;
  },
  captchaToken?: string | null
) {
  // SEC-36: see saveEventField.
  const virtualUrl = data.virtualUrl ? HttpUrlSchema.parse(data.virtualUrl) : null;
  data = EventLocationSchema.parse(data);
  const event = await assertHostOrCohost(eventId);
  await assertCaptcha("event_edit", captchaToken);
  await db.event.update({
    where: { id: eventId },
    data: {
      locationType: data.locationType,
      locationName: data.locationName || null,
      locationAddress: data.locationAddress || null,
      virtualUrl,
    },
  });
  const locDetail = (() => {
    if (data.locationType === "VIRTUAL") return "Location set to virtual";
    if (data.locationType === "TBD") return "Location set to TBD";
    return data.locationName ? `Location updated to "${data.locationName}"` : "Location updated";
  })();
  logActivity(eventId, "event_location", locDetail).catch(logSafe("saveEventLocation"));
  revalidatePath(`/e/${event.slug}`);
}

// ── Theme ──────────────────────────────────────────────────────────────────────

/**
 * Optional theme fields. `undefined` leaves a stored value unchanged; `null`
 * clears it. The effect source is written atomically: `effectIconIds` is only
 * accepted together with `effectId`, a custom mixture must carry its 1–3
 * catalog ids, and choosing None or a built-in set clears the stored ids.
 */
export interface ThemeExtras extends StoredEffectFields {
  fontId?: string | null;
}

async function validateThemeExtras(extras: ThemeExtras) {
  if (!isValidFontId(extras.fontId)) throw new Error(await eventActionMessage("unknownFont"));
  if (!isValidEffectSource(extras.effectId))
    throw new Error(await eventActionMessage("unknownEffect"));
  if (!isValidEffectDensity(extras.effectDensity))
    throw new Error(await eventActionMessage("invalidDensity"));
  if (!isValidEffectSpeed(extras.effectSpeed))
    throw new Error(await eventActionMessage("invalidSpeed"));
  if (!isValidEffectSize(extras.effectSize))
    throw new Error(await eventActionMessage("invalidSize"));
  if (!isValidEffectMovement(extras.effectMovement))
    throw new Error(await eventActionMessage("invalidMovement"));

  const ids = extras.effectIconIds;
  if (extras.effectId === CUSTOM_EFFECT_ID) {
    if (!isValidLibraryIconIdList(ids) || !(await areLibraryIconIdsKnown(ids)))
      throw new Error(await eventActionMessage("invalidEffectIcons"));
  } else if (ids !== undefined) {
    // Ids only travel with their source, and only a custom source has any.
    const empty = ids === null || (Array.isArray(ids) && ids.length === 0);
    if (extras.effectId === undefined || !empty)
      throw new Error(await eventActionMessage("invalidEffectIcons"));
  }
}

/** The stored icon list that goes with a newly written effect source. */
function effectIconIdsFor(extras: ThemeExtras): string[] | undefined {
  if (extras.effectId === undefined) return undefined;
  return extras.effectId === CUSTOM_EFFECT_ID ? [...(extras.effectIconIds ?? [])] : [];
}

export async function saveEventTheme(
  eventId: string,
  baseTheme: BaseTheme,
  gradientFrom: string,
  gradientTo: string,
  accentColor: string,
  presetId?: string | null,
  cardOpacity?: number | null,
  extras?: ThemeExtras,
  captchaToken?: string | null
) {
  const event = await assertHostOrCohost(eventId);
  await assertCaptcha("event_theme", captchaToken);
  ({ baseTheme, gradientFrom, gradientTo, accentColor, cardOpacity } = EventThemeSchema.parse({
    baseTheme,
    gradientFrom,
    gradientTo,
    accentColor,
    cardOpacity,
  }));
  if (extras) await validateThemeExtras(extras);
  const effectIconIds = extras ? effectIconIdsFor(extras) : undefined;
  await db.eventTheme.upsert({
    where: { eventId },
    update: {
      baseTheme,
      gradientFrom,
      gradientTo,
      accentColor,
      ...(presetId !== undefined ? { appliedPresetId: presetId } : {}),
      ...(cardOpacity !== undefined ? { cardOpacity } : {}),
      ...(extras && extras.fontId !== undefined ? { fontId: extras.fontId } : {}),
      ...(extras && extras.effectId !== undefined ? { effectId: extras.effectId } : {}),
      ...(effectIconIds !== undefined ? { effectIconIds } : {}),
      ...(extras && extras.effectMovement !== undefined
        ? { effectMovement: extras.effectMovement }
        : {}),
      ...(extras && extras.effectDensity !== undefined
        ? { effectDensity: extras.effectDensity }
        : {}),
      ...(extras && extras.effectSpeed !== undefined ? { effectSpeed: extras.effectSpeed } : {}),
      ...(extras && extras.effectSize !== undefined ? { effectSize: extras.effectSize } : {}),
    },
    create: {
      eventId,
      baseTheme,
      gradientFrom,
      gradientTo,
      accentColor,
      appliedPresetId: presetId ?? null,
      cardOpacity: cardOpacity ?? null,
      fontId: extras?.fontId ?? null,
      effectId: extras?.effectId ?? null,
      effectIconIds: effectIconIds ?? [],
      effectMovement: extras?.effectMovement ?? null,
      effectDensity: extras?.effectDensity ?? null,
      effectSpeed: extras?.effectSpeed ?? null,
      effectSize: extras?.effectSize ?? null,
    },
  });
  revalidatePath(`/e/${event.slug}`);
}

// ── Event settings ─────────────────────────────────────────────────────────────

export async function saveEventSettings(
  eventId: string,
  settings: Partial<GuestRsvpDisplayFields> & {
    rsvpEnabled?: boolean;
    commentsEnabled?: boolean;
    plusOneAllowed?: boolean;
    plusOneMax?: number;
    plusOneNamesRequired?: boolean;
    approvalRequired?: boolean;
    rsvpDeadline?: string | null;
    allowEditAfterDeadline?: boolean;
    capacity?: number | null;
    guestListVis?: "ALL" | "GUESTS_ONLY" | "HOST_ONLY";
    visibility?: "PUBLIC" | "UNLISTED" | "PRIVATE";
    maybeEnabled?: boolean;
    questionnaireEnabled?: boolean;
    showTimestamps?: boolean;
    password?: string | null;
    guestSharingEnabled?: boolean;
    guestsCanInvite?: boolean;
    hostDisplayName?: string | null;
    hostAlertsEnabled?: boolean;
    /** A supported language, or null to follow the site default. */
    uiLocale?: string | null;
  },
  captchaToken?: string | null
): Promise<{ success: boolean; error?: string }> {
  const event = await assertHostOrCohost(eventId);
  await assertCaptcha("event_settings", captchaToken);

  const session = await getSession();
  const isOwner = event.hostId === session?.userId || session?.role === "ADMIN";
  if (!isOwner && settings.hostDisplayName !== undefined) {
    const currentEvent = await db.event.findUnique({
      where: { id: eventId },
      select: { hostDisplayName: true },
    });
    if (settings.hostDisplayName !== currentEvent?.hostDisplayName) {
      throw new Error(await eventActionMessage("hostDisplayNameDenied"));
    }
  }

  // SEC-20: validate against an explicit allow-list before spreading into the
  // update, so unknown keys (status, slug, hostId, …) can't be mass-assigned.
  const { password, rsvpDeadline, ...rest } = SaveEventSettingsSchema.parse(settings);
  // URL/visibility decisions for Unlisted must pass through the dedicated
  // compare-and-set action, including the explicit guessability choice.
  if (rest.visibility === "UNLISTED") {
    return { success: false, error: await eventActionMessage("unlistedUrlDecision") };
  }
  const passwordHash =
    password === undefined
      ? undefined
      : password === null || password === ""
        ? null
        : await bcrypt.hash(password, 10);
  // #982: the settings and the schedules they need commit together, so a failed
  // schedule write leaves the stored settings as they were (which is what the
  // client restores). Pages refresh only after the commit.
  await db.$transaction(async (tx) => {
    const current = await tx.event.update({
      where: { id: eventId },
      data: {
        ...rest,
        ...(passwordHash !== undefined ? { passwordHash } : {}),
        rsvpDeadline: rsvpDeadline
          ? new Date(rsvpDeadline)
          : rsvpDeadline === null
            ? null
            : undefined,
      },
      select: { startAt: true },
    });
    // When RSVPs are turned back on for an event created info-only, seed the
    // default reminder/nudge schedule once, marking already-elapsed offsets
    // consumed so they never fire late.
    if (rest.rsvpEnabled !== true) return;
    if ((await tx.notificationSchedule.count({ where: { eventId } })) > 0) return;
    const now = new Date();
    const consumedAtFor = (hoursBefore: number) =>
      current.startAt.getTime() - hoursBefore * 3600 * 1000 <= now.getTime() ? now : null;
    await tx.notificationSchedule.createMany({
      data: [
        {
          eventId,
          kind: "reminder",
          hoursBefore: 24,
          consumedAt: consumedAtFor(24),
        },
        {
          eventId,
          kind: "nudge",
          hoursBefore: 72,
          consumedAt: consumedAtFor(72),
        },
      ],
      skipDuplicates: true,
    });
  });
  revalidatePath(`/e/${event.slug}`);
  revalidatePath(`/e/${event.slug}/settings`);
  revalidatePath(`/e/${event.slug}/guests`);
  revalidatePath(`/dashboard`);
  revalidatePath(`/`);
  return { success: true };
}

// ── Date/time edit ─────────────────────────────────────────────────────────────

export async function saveEventDates(
  eventId: string,
  startAt: string, // "YYYY-MM-DDTHH:MM" in the event's timezone
  endAt: string | null,
  captchaToken?: string | null
) {
  const session = await getSession();
  if (!session || !session.sessionId) throw new Error("Unauthorized");
  const sessionId = session.sessionId;
  const event = await assertHostOrCohost(eventId);
  await assertCaptcha("event_edit", captchaToken);
  ({ startAt, endAt } = EventDatesSchema.parse({ startAt, endAt }));
  await db.$transaction(async (tx) => {
    // Lock the host and acting accounts in sorted order before the event schedule
    // lock so rescheduling serializes with account deletion, co-host removal, and
    // admin demotion in one deadlock-free lock order (#1032).
    for (const accountId of [...new Set([event.hostId, session.userId])].sort()) {
      await lockAccount(tx, accountId);
    }
    // Schedule edits and scheduler claims use this same lock.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`schedule:${eventId}`}, 0))`;
    const now = new Date();
    const [activeSession, evt, actor] = await Promise.all([
      tx.session.findUnique({
        where: { id: sessionId },
        select: { userId: true, expiresAt: true },
      }),
      tx.event.findUnique({
        where: { id: eventId },
        select: {
          hostId: true,
          status: true,
          timezone: true,
          startAt: true,
          coHosts: { select: { userId: true } },
        },
      }),
      tx.user.findUnique({
        where: { id: session.userId },
        select: { role: true, deletedAt: true },
      }),
    ]);
    // Recheck the session row under the actor's account lock so a concurrent
    // scheduleUserDeletion() revocation cannot be bypassed by a waiting edit (#1032).
    if (
      !activeSession ||
      activeSession.userId !== session.userId ||
      activeSession.expiresAt <= now
    ) {
      throw new Error("Unauthorized");
    }
    if (!evt || evt.status === "DELETED")
      throw new Error(await eventActionMessage("eventNotFound"));
    // Recheck ownership and organizer authority inside the locked transaction so a
    // concurrent account deletion/reassignment or demotion cannot be bypassed (#1032).
    const isOwner = evt.hostId === session.userId;
    const isCohost = evt.coHosts.some((ch) => ch.userId === session.userId);
    const isAdmin = actor?.role === "ADMIN";
    if (
      !actor ||
      actor.deletedAt !== null ||
      evt.hostId !== event.hostId ||
      (!isOwner && !isCohost && !isAdmin)
    ) {
      throw new Error("Forbidden");
    }
    const nextStart = tzLocalToUtc(startAt, evt.timezone);
    await tx.event.update({
      where: { id: eventId },
      data: { startAt: nextStart, endAt: endAt ? tzLocalToUtc(endAt, evt.timezone) : null },
    });
    if (evt.startAt.getTime() !== nextStart.getTime()) {
      // A new event date creates new occurrences, but never catch up elapsed offsets.
      await tx.$executeRaw`
        UPDATE "NotificationSchedule"
        SET "consumedAt" = CASE
          WHEN ${nextStart}::timestamp - "hoursBefore" * INTERVAL '1 hour' <= ${now}::timestamp THEN ${now}::timestamp
          ELSE NULL END
        WHERE "eventId" = ${eventId}
      `;
    }
  });
  const [d, t] = startAt.split("T");
  const [, mo, day] = d.split("-");
  const months = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];
  const [h, min] = t.split(":").map(Number);
  const timeStr = `${h % 12 || 12}:${String(min).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
  logActivity(
    eventId,
    "event_date",
    `Date updated to ${months[parseInt(mo) - 1]} ${parseInt(day)} at ${timeStr}`
  ).catch(logSafe("saveEventDates"));
  revalidatePath(`/e/${event.slug}`);
}

// ── Cover image ────────────────────────────────────────────────────────────────

export async function saveCoverImage(eventId: string, url: string, captchaToken?: string | null) {
  url = UploadPathSchema.parse(url);
  const event = await assertHostOrCohost(eventId);
  await assertCaptcha("image_assign", captchaToken);
  const previous = await withUploadLock(async (tx) => {
    await assertUploadExists(url);
    const old = await tx.eventTheme.findUnique({
      where: { eventId },
      select: { coverImageUrl: true },
    });
    await tx.eventTheme.upsert({
      where: { eventId },
      update: { coverImageUrl: url },
      create: { eventId, coverImageUrl: url },
    });
    return old?.coverImageUrl;
  });
  await releaseUpload(previous);
  revalidatePath(`/e/${event.slug}`);
}

export async function removeCoverImage(eventId: string) {
  const event = await assertHostOrCohost(eventId);
  const previous = await withUploadLock(async (tx) => {
    const old = await tx.eventTheme.findUnique({
      where: { eventId },
      select: { coverImageUrl: true },
    });
    await tx.eventTheme.update({ where: { eventId }, data: { coverImageUrl: null } });
    return old?.coverImageUrl;
  });
  await releaseUpload(previous);
  revalidatePath(`/e/${event.slug}`);
}

// ── Public theme preset fetch (for the SettingsPage theme builder) ────────────

export async function getActiveThemePresets() {
  return db.themePreset.findMany({
    where: { active: true },
    select: {
      id: true,
      name: true,
      emoji: true,
      base: true,
      gradientFrom: true,
      gradientTo: true,
      accentColor: true,
      seasonal: true,
      month: true,
      cardOpacity: true,
      fontId: true,
      presentation: true,
    },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
}

// Tombstones the event as DELETED and hard-deletes all guest data for GDPR compliance.
// Only the host (or admin) may delete their event this way.
export async function deleteEvent(eventId: string) {
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: { id: true, slug: true, status: true, theme: { select: { coverImageUrl: true } } },
  });
  if (!event) throw new Error(await eventActionMessage("eventNotFound"));
  await assertHost(eventId);
  if (event.status === "DELETED") throw new Error(await eventActionMessage("alreadyDeleted"));

  // Hard-delete all guest data before tombstoning (GDPR: purpose no longer exists)
  await db.$transaction([
    db.notificationSettings.deleteMany({ where: { eventId } }),
    db.notificationSchedule.deleteMany({ where: { eventId } }),
    db.rSVPAnswer.deleteMany({ where: { rsvp: { eventId } } }),
    db.questionnaireAnswer.deleteMany({ where: { submission: { eventId } } }),
    db.questionnaireSubmission.deleteMany({ where: { eventId } }),
    db.plusOneGuest.deleteMany({ where: { rsvp: { eventId } } }),
    db.rSVP.deleteMany({ where: { eventId } }),
    db.checkIn.deleteMany({ where: { eventId } }),
    db.comment.deleteMany({ where: { eventId } }),
    db.pollVote.deleteMany({ where: { poll: { eventId } } }),
    db.pollOption.deleteMany({ where: { poll: { eventId } } }),
    db.poll.deleteMany({ where: { eventId } }),
    db.potluckClaim.deleteMany({ where: { potluckItem: { eventId } } }),
    db.potluckItem.deleteMany({ where: { eventId } }),
    db.invitation.deleteMany({ where: { eventId } }),
    db.eventUpdate.deleteMany({ where: { eventId } }),
    db.eventInfoSection.deleteMany({ where: { eventId } }),
    db.activityEvent.deleteMany({ where: { eventId } }),
    db.eventCoHost.deleteMany({ where: { eventId } }),
    db.coHostInvitation.deleteMany({ where: { eventId } }),
    db.eventTheme.deleteMany({ where: { eventId } }),
    db.rSVPField.deleteMany({ where: { eventId } }),
    db.event.update({ where: { id: eventId }, data: { status: "DELETED" } }),
  ]);

  revalidatePath(`/e/${event.slug}`);
  await releaseUpload(event.theme?.coverImageUrl);
  revalidatePath("/dashboard");
  revalidatePath("/");
  return { success: true };
}
