"use server";

import { eventActionMessage } from "./localization";

import { revalidatePath } from "next/cache";
import { PotluckItemSchema, PotluckClaimSchema } from "@/lib/schemas";
import { db } from "@/lib/db";
import { getSession } from "@/lib/session";
import { logActivity } from "@/lib/activity";
import { logSafe } from "@/lib/logger";
import {
  assertHostOrCohost,
  findApprovedGuestByToken,
  findOwnedRsvpIds,
  isHostOrCohost,
} from "./shared";
import { assertCaptcha } from "@/lib/captcha";
import { canGuestParticipate } from "@/lib/eventAccess";
import { isForeignKeyViolation } from "@/lib/prisma-errors";

// ── Potluck ───────────────────────────────────────────────────────────────────

export async function addPotluckItem(
  eventId: string,
  label: string,
  quantity: number = 1,
  captchaToken?: string | null
) {
  ({ label, quantity } = PotluckItemSchema.parse({ label, quantity }));
  const event = await assertHostOrCohost(eventId);
  await assertCaptcha("potluck_manage", captchaToken);
  if (!event.rsvpEnabled) {
    throw new Error(await eventActionMessage("rsvpsDisabled"));
  }
  const item = await db.potluckItem.create({ data: { eventId, label, quantity } });
  revalidatePath(`/e/${event.slug}`);
  return { success: true, id: item.id };
}

export async function removePotluckItem(itemId: string) {
  const item = await db.potluckItem.findUnique({
    where: { id: itemId },
    select: { eventId: true, event: { select: { slug: true } } },
  });
  if (!item) throw new Error(await eventActionMessage("forbidden"));
  await assertHostOrCohost(item.eventId);
  await db.potluckItem.delete({ where: { id: itemId } });
  revalidatePath(`/e/${item.event.slug}`);
}

export async function claimPotluckItem(
  itemId: string,
  guestName: string,
  claimedQty: number = 1,
  guestEditToken?: string
) {
  ({ guestName, claimedQty } = PotluckClaimSchema.parse({ guestName, claimedQty }));
  const item = await db.potluckItem.findUnique({
    where: { id: itemId },
    include: {
      claims: true,
      event: {
        select: {
          id: true,
          slug: true,
          status: true,
          visibility: true,
          passwordHash: true,
          rsvpEnabled: true,
          hostId: true,
          coHosts: { select: { userId: true } },
        },
      },
    },
  });
  if (!item) return { success: false, error: await eventActionMessage("itemNotFound") };
  if (item.event.rsvpEnabled === false) {
    return { success: false, error: await eventActionMessage("rsvpsDisabled") };
  }

  // SEC-4 / SEC-24: host/cohost session, OR an approved RSVP proven by its
  // secret editToken. The claimant name is taken from that RSVP, never the
  // client, so a caller can't claim under someone else's identity.
  const session = await getSession();
  let rsvpId: string | null = null;
  if (!isHostOrCohost(session, item.event)) {
    // #979: a published event and the page's access gate come first.
    if (!(await canGuestParticipate(item.event, { token: guestEditToken }))) {
      return { success: false, error: await eventActionMessage("forbidden") };
    }
    const rsvp = await findApprovedGuestByToken(guestEditToken, item.eventId);
    if (!rsvp) {
      return { success: false, error: await eventActionMessage("claimRsvpRequired") };
    }
    // Only a guest who has responded GOING may claim.
    if (rsvp.status !== "GOING" || !rsvp.responded) {
      return { success: false, error: await eventActionMessage("claimGoingRequired") };
    }
    guestName = rsvp.guestName;
    rsvpId = rsvp.id;
  }

  const outcome = await db
    .$transaction(async (tx) => {
      await tx.$executeRaw`SELECT id FROM "PotluckItem" WHERE id = ${itemId} FOR UPDATE`;
      const current = await tx.potluckItem.findUnique({
        where: { id: itemId },
        include: { claims: true },
      });
      if (!current) return { claim: null, remaining: 0 };
      const remaining =
        current.quantity - current.claims.reduce((sum, entry) => sum + entry.quantity, 0);
      if (claimedQty > remaining) return { claim: null, remaining };
      const claim = await tx.potluckClaim.create({
        data: {
          potluckItemId: itemId,
          guestName,
          quantity: claimedQty,
          rsvpId,
          userId: rsvpId ? null : session!.userId,
        },
      });
      return { claim, remaining };
    })
    .catch((error: unknown) => {
      // #982: the RSVP was deleted after it was checked, and its foreign key refused
      // the claim. Nothing was written.
      if (rsvpId && isForeignKeyViolation(error)) return null;
      throw error;
    });
  if (!outcome) return { success: false, error: await eventActionMessage("claimRsvpRequired") };
  const { claim, remaining } = outcome;
  if (!claim)
    return { success: false, error: await eventActionMessage("itemsRemaining", { remaining }) };

  const qtyStr = claimedQty > 1 ? ` (x${claimedQty})` : "";
  const activityEvent = await logActivity(
    item.eventId,
    "potluck_claim",
    `${guestName} is bringing${qtyStr}: ${item.label}`,
    guestName
  ).catch(logSafe("claimPotluckItem"));
  revalidatePath(`/e/${item.event.slug}`);
  return { success: true, activityEvent, claim };
}

export async function unclaimPotluckItem(itemId: string, claimId: string, guestEditToken?: string) {
  const item = await db.potluckItem.findUnique({
    where: { id: itemId },
    include: {
      claims: true,
      event: {
        select: { hostId: true, slug: true, status: true, coHosts: { select: { userId: true } } },
      },
    },
  });
  if (!item) return { success: false, error: await eventActionMessage("itemNotFound") };

  const session = await getSession();

  const claim = item.claims.find((entry) => entry.id === claimId);
  if (!claim) return { success: false, error: await eventActionMessage("claimNotFound") };
  if (!isHostOrCohost(session, item.event)) {
    // #979 owner cleanup: releasing your own claim needs only proof that you
    // own it (its RSVP's edit token or linked account, or the claiming account),
    // not publication or the access gate. DELETED events refuse.
    if (item.event.status === "DELETED") {
      return { success: false, error: await eventActionMessage("forbidden") };
    }
    const { rsvpIds } = await findOwnedRsvpIds(item.eventId, {
      editToken: guestEditToken,
      userId: session?.userId,
    });
    const ownsClaim =
      (!!claim.rsvpId && rsvpIds.includes(claim.rsvpId)) ||
      (!!claim.userId && claim.userId === session?.userId);
    if (!ownsClaim) {
      return { success: false, error: await eventActionMessage("unclaimRsvpRequired") };
    }
  }
  const guestName = claim.guestName;

  await db.potluckClaim.delete({
    where: { id: claim.id },
  });

  const activityEvent = await logActivity(
    item.eventId,
    "potluck_unclaim",
    `${guestName} won't bring: ${item.label}`,
    guestName
  ).catch(logSafe("unclaimPotluckItem"));
  revalidatePath(`/e/${item.event.slug}`);
  return { success: true, activityEvent };
}
