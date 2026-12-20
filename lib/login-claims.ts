import type { Tx } from "./login-methods";
import { lockEventContacts, type EventContact } from "./rsvp-contacts";

export async function verifiedContacts(tx: Tx, userId: string) {
  const identities = await tx.accountLoginIdentity.findMany({
    where: {
      method: { userId, revokedAt: null, verifiedAt: { not: null }, user: { deletedAt: null } },
      revokedAt: null,
      destination: { not: null },
    },
  });
  return identities.flatMap(({ channel, destination }) =>
    destination ? [{ channel, destination }] : []
  );
}

// Never reveal an unowned event. The claim UI receives only opaque RSVP ids.
export async function claimable(
  tx: Tx,
  userId: string,
  contacts: EventContact[],
  claim = false,
  id?: string
) {
  if (!contacts.length) return [];
  const where = {
    userId: null,
    contacts: { some: { OR: contacts } },
    event: {
      hostId: { not: userId },
      rsvpEnabled: true,
      status: { notIn: ["DRAFT", "DELETED"] as ("DRAFT" | "DELETED")[] },
    },
  };
  const candidates = await tx.rSVP.findMany({
    where,
    select: { id: true, eventId: true, contacts: true },
    orderBy: [{ eventId: "asc" }, { id: "asc" }],
  });
  const ids: string[] = [];
  for (const eventId of new Set(candidates.map((row) => row.eventId))) {
    const group = candidates.filter((row) => row.eventId === eventId);
    if (group.length !== 1 || (id !== undefined && group[0].id !== id)) continue;
    const candidate = group[0];
    if (claim) await lockEventContacts(tx, eventId, candidate.contacts);
    const current = await tx.rSVP.findFirst({
      where: { ...where, id: candidate.id, eventId },
      select: { contacts: true },
    });
    if (!current) continue;
    const all = current.contacts.map(({ channel, destination }) => ({ channel, destination }));
    if (
      !all.length ||
      all.length !== candidate.contacts.length ||
      all.some(
        (c) =>
          !candidate.contacts.some(
            (a) => a.channel === c.channel && a.destination === c.destination
          )
      )
    )
      continue;
    if (
      await tx.rSVP.findFirst({
        where: {
          eventId,
          id: { not: candidate.id },
          OR: [{ userId }, { contacts: { some: { OR: [...all, ...contacts] } } }],
        },
        select: { id: true },
      })
    )
      continue;
    if (
      await tx.accountLoginIdentity.findFirst({
        where: { OR: all, revokedAt: null, method: { userId: { not: userId }, revokedAt: null } },
        select: { id: true },
      })
    )
      continue;
    if (claim) {
      const updated = await tx.rSVP.updateMany({
        where: {
          ...where,
          id: candidate.id,
          eventId,
          AND: all.map((c) => ({ contacts: { some: c } })),
        },
        data: { userId },
      });
      if (!updated.count) continue;
    }
    ids.push(candidate.id);
  }
  return ids;
}
