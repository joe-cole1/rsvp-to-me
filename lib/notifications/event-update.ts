import { db } from "@/lib/db";
import { createEmailNotificationAdapter } from "@/lib/email";
import { createSmsNotificationAdapter } from "@/lib/sms";
import { getChannelDescriptor } from "./channels";
import { createTelegramNotificationAdapter } from "./apprise-adapter";
import { dispatchNotification } from "./dispatch";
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
      OR: [
        { guestEmail: { not: null } },
        { guestPhone: { not: null } },
        { contacts: { some: {} } },
      ],
    },
    select: recipientSelect,
  });
  if (!rows.length) return { accepted: 0, skipped: 0, failed: 0, uncertain: 0 };
  const recipients = await resolveRecipients("updates", rows);
  const event = await db.event.findUnique({
    where: { id: eventId },
    select: {
      title: true,
      theme: true,
      hostDisplayName: true,
      host: { select: { name: true, email: true } },
    },
  });
  if (!event) throw new Error("Notification event unavailable");
  const needsTelegram = recipients.some(
    (recipient) =>
      recipient.policy.channels.includes("telegram") && !!recipient.destinations.telegram
  );
  const adapters = await Promise.all([
    createEmailNotificationAdapter(),
    createSmsNotificationAdapter(),
    needsTelegram
      ? createTelegramNotificationAdapter()
      : Promise.resolve({
          channel: "telegram" as const,
          available: false,
          kinds: getChannelDescriptor("telegram").adapterKinds,
          deliver: async (_msg: unknown, targets: { length: number }) =>
            Array.from({ length: targets.length }, () => ({
              status: "skipped" as const,
              reason: "unavailable" as const,
            })),
        }),
  ]);
  const report = await dispatchNotification(
    {
      kind: "event_update",
      id: updateId,
      eventSlug,
      eventTitle: event.title,
      body,
      hostName: event.hostDisplayName ?? event.host.name,
      replyTo: event.host.email || undefined,
      theme: event.theme,
    },
    recipients,
    adapters
  );
  return report.summary;
}
