import type { Prisma } from "@/app/generated/prisma/client";
import { normalizeDestination, type Channel } from "@/lib/notifications/channels";

export type EventContact = { channel: string; destination: string };
export function eventContact(row: { contacts?: EventContact[] }, channel: string) {
  return row.contacts?.find((contact) => contact.channel === channel)?.destination ?? null;
}
export function projectEventContacts<T extends { contacts: EventContact[] }>(row: T) {
  const { contacts, ...rest } = row;
  return {
    ...rest,
    guestEmail: eventContact({ contacts }, "email"),
    guestPhone: eventContact({ contacts }, "sms"),
  };
}

export async function lockEventContacts(
  tx: Pick<Prisma.TransactionClient, "$executeRaw">,
  eventId: string,
  contacts: EventContact[]
) {
  const keys = contacts.map(
    ({ channel, destination }) =>
      `invitation:${eventId}:${channel}:${normalizeDestination(channel, destination)}`
  );
  for (const key of [...new Set(keys)].sort())
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

type RsvpContactClient = Pick<Prisma.TransactionClient, "rsvpContact">;

export async function upsertRsvpContact(
  tx: RsvpContactClient,
  input: {
    rsvpId: string;
    eventId: string;
    channel: Channel;
    destination: string | null | undefined;
  }
): Promise<void> {
  const normalized = input.destination
    ? normalizeDestination(input.channel, input.destination)
    : "";
  if (!normalized) {
    await deleteRsvpContact(tx, input.rsvpId, input.channel);
    return;
  }
  await tx.rsvpContact.upsert({
    where: { rsvpId_channel: { rsvpId: input.rsvpId, channel: input.channel } },
    create: {
      rsvpId: input.rsvpId,
      eventId: input.eventId,
      channel: input.channel,
      destination: normalized,
    },
    update: {
      eventId: input.eventId,
      destination: normalized,
    },
  });
}

export async function deleteRsvpContact(
  tx: RsvpContactClient,
  rsvpId: string,
  channel: Channel
): Promise<void> {
  await tx.rsvpContact.deleteMany({
    where: { rsvpId, channel },
  });
}

/**
 * Dual-write legacy RSVP email/phone fields into `RsvpContact` inside the same
 * transaction so v2 columns and v3 normalized contacts stay synchronized.
 */
export async function syncRsvpLegacyContacts(
  tx: RsvpContactClient,
  input: {
    rsvpId: string;
    eventId: string;
    guestEmail?: string | null;
    guestPhone?: string | null;
  }
): Promise<void> {
  if (input.guestEmail !== undefined) {
    await upsertRsvpContact(tx, {
      rsvpId: input.rsvpId,
      eventId: input.eventId,
      channel: "email",
      destination: input.guestEmail,
    });
  }
  if (input.guestPhone !== undefined) {
    await upsertRsvpContact(tx, {
      rsvpId: input.rsvpId,
      eventId: input.eventId,
      channel: "sms",
      destination: input.guestPhone,
    });
  }
}
