import { db } from "@/lib/db";
import { deliver } from "./service";
import { resolveRecipients, recipientSelect } from "./resolve";
import type { DeliverySummary } from "./types";

/** The event domain owns audience selection; transports never query guest identity. */
export async function notifyEventUpdate(
  eventId: string,
  eventSlug: string,
  updateId: string,
  body: string
): Promise<DeliverySummary> {
  const rows = await db.rSVP.findMany({
    where: {
      eventId,
      OR: [{ contacts: { some: {} } }, { userId: { not: null } }],
    },
    select: recipientSelect,
  });
  if (!rows.length) return { accepted: 0, skipped: 0, failed: 0, uncertain: 0 };
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: {
      title: true,
      status: true,
      theme: true,
      hostDisplayName: true,
      host: { select: { name: true, email: true } },
    },
  });
  if (!event) throw new Error("Notification event unavailable");
  if (event.status !== "PUBLISHED") return { accepted: 0, skipped: 0, failed: 0, uncertain: 0 };
  const recipients = await resolveRecipients("updates", rows);
  const report = await deliver(
    {
      kind: "event_update",
      id: updateId,
      eventId,
      eventSlug,
      eventTitle: event.title,
      body,
      hostName: event.hostDisplayName ?? event.host.name,
      replyTo: event.host.email || undefined,
      theme: event.theme,
    },
    recipients
  );
  return report.summary;
}
