"use server";
import { lockEventContacts } from "@/lib/rsvp-contacts";

import { eventActionMessage, phoneCountryCodeMessage } from "./localization";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { logActivity } from "@/lib/activity";
import { logSafe } from "@/lib/logger";
import { getSession } from "@/lib/session";
import { getChannelConfig } from "@/lib/config";
import { hasCountryCode, normalizePhone } from "@/lib/phone";
import { AddWalkInSchema } from "@/lib/schemas";
import { assertHostOrCohost } from "./shared";
import { assertCaptcha } from "@/lib/captcha";
import { syncRsvpLegacyContacts } from "@/lib/rsvp-contacts";

type EligibleRsvp = {
  id: string;
  eventId: string;
  guestName: string;
  approved: boolean;
  status: "GOING" | "MAYBE" | "NO" | "INVITED";
  event: { slug: string; rsvpEnabled: boolean };
};

async function getAuthorizedRsvp(rsvpId: string): Promise<{
  session: NonNullable<Awaited<ReturnType<typeof getSession>>>;
  rsvp: EligibleRsvp;
}> {
  const session = await getSession();
  if (!session) throw new Error(await eventActionMessage("unauthorized"));

  const rsvp = await db.rSVP.findUnique({
    where: { id: rsvpId },
    select: {
      id: true,
      eventId: true,
      guestName: true,
      approved: true,
      status: true,
      event: { select: { slug: true, rsvpEnabled: true } },
    },
  });
  if (!rsvp) throw new Error(await eventActionMessage("forbidden"));
  await assertHostOrCohost(rsvp.eventId);
  if (rsvp.event.rsvpEnabled === false) {
    throw new Error(await eventActionMessage("rsvpsDisabled"));
  }
  return { session, rsvp };
}

function isUniqueConflict(error: unknown): boolean {
  return !!error && typeof error === "object" && "code" in error && error.code === "P2002";
}

export async function checkInRsvp(rsvpId: string) {
  const { session, rsvp } = await getAuthorizedRsvp(rsvpId);
  const existing = await db.checkIn.findUnique({ where: { rsvpId } });
  if (existing) return { success: true as const, checkIn: existing, alreadyCheckedIn: true };

  let checkIn;
  try {
    checkIn = await db.checkIn.create({
      data: {
        eventId: rsvp.eventId,
        rsvpId,
        checkedInBy: session.email,
      },
    });
  } catch (error) {
    if (!isUniqueConflict(error)) throw error;
    checkIn = await db.checkIn.findUnique({ where: { rsvpId } });
    if (!checkIn) throw error;
    return { success: true as const, checkIn, alreadyCheckedIn: true };
  }

  logActivity(rsvp.eventId, "check_in", `checked in ${rsvp.guestName}`, session.email).catch(
    logSafe("checkInRsvp")
  );
  revalidatePath(`/e/${rsvp.event.slug}/guests`);
  revalidatePath(`/e/${rsvp.event.slug}`);
  return { success: true as const, checkIn, alreadyCheckedIn: false };
}

export async function undoCheckIn(rsvpId: string) {
  const { session, rsvp } = await getAuthorizedRsvp(rsvpId);
  const deleted = await db.checkIn.deleteMany({ where: { rsvpId, eventId: rsvp.eventId } });

  if (deleted.count > 0) {
    logActivity(
      rsvp.eventId,
      "check_in_undo",
      `undid check-in for ${rsvp.guestName}`,
      session.email
    ).catch(logSafe("undoCheckIn"));
  }
  revalidatePath(`/e/${rsvp.event.slug}/guests`);
  revalidatePath(`/e/${rsvp.event.slug}`);
  return { success: true as const, wasCheckedIn: deleted.count > 0 };
}

export async function addWalkIn(rawInput: unknown, captchaToken?: string | null) {
  const session = await getSession();
  if (!session) throw new Error(await eventActionMessage("unauthorized"));
  await assertCaptcha("walkin_create", captchaToken);
  const parsed = AddWalkInSchema.safeParse(rawInput);
  if (!parsed.success) {
    return { success: false as const, error: await eventActionMessage("walkInInvalid") };
  }
  const data = parsed.data;
  const event = await assertHostOrCohost(data.eventId);
  if (event.rsvpEnabled === false) {
    return { success: false as const, error: await eventActionMessage("rsvpsDisabled") };
  }
  const channels = await getChannelConfig();

  if (data.guestEmail && !channels.email) {
    return { success: false as const, error: await eventActionMessage("emailDisabled") };
  }
  if (data.guestPhone && !channels.sms) {
    return { success: false as const, error: await eventActionMessage("smsDisabled") };
  }

  const guestEmail = data.guestEmail || null;
  const guestPhone = data.guestPhone ? normalizePhone(data.guestPhone) : null;
  const contactFilters = [
    ...(guestEmail ? [{ channel: "email", destination: guestEmail.toLowerCase().trim() }] : []),
    ...(guestPhone ? [{ channel: "sms", destination: guestPhone }] : []),
  ];
  const result = await db.$transaction(async (tx) => {
    await lockEventContacts(tx, data.eventId, contactFilters);
    if (contactFilters.length > 0) {
      const matches = await tx.rSVP.findMany({
        where: { eventId: data.eventId, contacts: { some: { OR: contactFilters } } },
        select: { id: true, guestName: true, status: true, approved: true },
        take: 2,
      });
      if (matches.length > 1) {
        return {
          success: false as const,
          error: await eventActionMessage("ambiguousContact"),
        };
      }
      if (matches[0]) {
        const matchedRsvp = matches[0];
        const prior = await tx.checkIn.findUnique({ where: { rsvpId: matchedRsvp.id } });
        const checkIn =
          prior ??
          (await tx.checkIn.upsert({
            where: { rsvpId: matchedRsvp.id },
            create: { eventId: data.eventId, rsvpId: matchedRsvp.id, checkedInBy: session.email },
            update: {},
          }));
        const alreadyCheckedIn = !!prior;
        return {
          success: true as const,
          kind: "existing" as const,
          rsvpId: matchedRsvp.id,
          guestName: matchedRsvp.guestName,
          status: matchedRsvp.status,
          approved: matchedRsvp.approved,
          checkIn,
          alreadyCheckedIn,
        };
      }
    }

    // A guest already on the list is found by the number they were saved with.
    // Only a new number needs its country code.
    if (guestPhone && !hasCountryCode(guestPhone))
      return { success: false as const, error: await phoneCountryCodeMessage() };

    let userId: string | undefined;
    if (guestEmail) {
      const user = await tx.user.upsert({
        where: { email: guestEmail },
        create: { email: guestEmail, name: data.guestName },
        update: {},
        select: { id: true },
      });
      userId = user.id;
    } else if (guestPhone) {
      const user = await tx.user.upsert({
        where: { phone: guestPhone },
        create: { phone: guestPhone, name: data.guestName },
        update: {},
        select: { id: true },
      });
      userId = user.id;
    }

    const rsvp = await tx.rSVP.create({
      data: {
        eventId: data.eventId,
        guestName: data.guestName,
        guestEmail,
        guestPhone,
        status: "GOING",
        responded: true,
        approved: true,
        plusOneCount: data.totalPartySize - 1,
        userId,
      },
      select: {
        id: true,
        guestName: true,
        guestEmail: true,
        guestPhone: true,
        status: true,
        plusOneCount: true,
        approved: true,
        note: true,
        createdAt: true,
      },
    });
    const checkIn = await tx.checkIn.create({
      data: {
        eventId: data.eventId,
        rsvpId: rsvp.id,
        checkedInBy: session.email,
      },
    });
    await syncRsvpLegacyContacts(tx, {
      rsvpId: rsvp.id,
      eventId: data.eventId,
      guestEmail: rsvp.guestEmail,
      guestPhone: rsvp.guestPhone,
    });
    return { success: true as const, kind: "created" as const, rsvp, checkIn };
  });
  if (!result.success) return result;
  if (result.kind === "existing") {
    if (!result.alreadyCheckedIn)
      logActivity(data.eventId, "check_in", `checked in ${result.guestName}`, session.email).catch(
        logSafe("addWalkInExisting")
      );
    revalidatePath(`/e/${event.slug}/guests`);
    return result;
  }

  logActivity(
    data.eventId,
    "walk_in",
    `added and checked in ${data.guestName}`,
    session.email
  ).catch(logSafe("addWalkIn"));
  revalidatePath(`/e/${event.slug}/guests`);
  revalidatePath(`/e/${event.slug}`);
  return result;
}
