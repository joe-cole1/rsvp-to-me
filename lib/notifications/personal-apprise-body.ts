import "server-only";
import { SITE_NAME, isEventTitlePublic } from "@/lib/event-social";
import { logger } from "@/lib/logger";
import { registry, type ProviderKey } from "@/lib/apprise/personal-providers";
import { getTranslator } from "@/i18n/server";
import type { Locale } from "@/i18n/config";
import { assertSharedPayloadSafe, projectAppriseTierPayload, type RecipientTier } from "./channels";
import type { NotificationMessage } from "./types";

type LiveEventPrivacy = {
  id: string;
  title: string;
  slug: string;
  visibility: "PUBLIC" | "UNLISTED" | "PRIVATE";
  passwordHash: string | null;
  status: "DRAFT" | "PUBLISHED" | "CANCELLED" | "DELETED";
  rsvpEnabled: boolean;
  startAt: Date;
  hostAlertsEnabled: boolean;
};

type Translate = Awaited<ReturnType<typeof getTranslator>>;
type EventMessage = Exclude<NotificationMessage, { kind: "connection_verification" }>;

/** Shared-tier copy per operation; `Title` names a public event, `Private` never does. */
const SHARED_COPY = {
  confirmation: "sharedConfirmation",
  approval: "sharedApproval",
  updates: "sharedUpdate",
  reminders: "sharedReminder",
} as const;

/** What the message says about its guest and event. Only some of it may leave for a given tier. */
function messageDetails(message: EventMessage, t: Translate) {
  switch (message.kind) {
    case "host_alert": {
      const { guestName, status, plusOneCount, goingCount, maybeCount, noCount } = message.options;
      const note = message.options.note?.trim() ?? "";
      return {
        operation: "host_alerts" as const,
        guestName,
        note,
        shortNote: note.length > 60 ? `${note.slice(0, 60)}…` : note,
        counts: t("Telegram.counts", {
          status: t(`Telegram.status.${status}`),
          plusStr: plusOneCount > 0 ? ` +${plusOneCount}` : "",
          going: goingCount,
          maybe: maybeCount,
          no: noCount,
        }),
      };
    }
    case "confirmation":
      return {
        operation: "confirmation" as const,
        guestName: message.options.guestName,
        editToken: message.options.editToken,
      };
    case "approval":
      return {
        operation: "approval" as const,
        guestName: message.options.guestName,
        update: message.options.message ?? "",
      };
    case "event_update":
      return {
        operation:
          message.operation === "reminders" ? ("reminders" as const) : ("updates" as const),
        update: message.smsBody ?? message.body,
        fullUpdate: message.body,
      };
  }
}

export function mentionSafe(provider: string | null, text: string) {
  if (!provider || !Object.hasOwn(registry, provider)) return text;
  switch (registry[provider as ProviderKey].mentions) {
    case "none":
      return text;
    case "google_chat":
      return text.replace(/<(users\/)/gi, "<\u200b$1");
    case "names":
      // Mattermost also notifies people named with a plain @username.
      return text.replace(/@(?=\w)/g, "@\u200b").replace(/<([@!])/g, "<\u200b$1");
    case "groups":
      return text
        .replace(/@(everyone|here|channel|all)\b/gi, "@\u200b$1")
        .replace(/<([@!])/g, "<\u200b$1");
  }
}
function messageMeta(message: EventMessage, t: Translate) {
  switch (message.kind) {
    case "host_alert":
      return { label: t("Notifications.titleHost"), type: "info" } as const;
    case "confirmation":
      return { label: t("Notifications.titleConfirmation"), type: "success" } as const;
    case "approval":
      return message.options.approved
        ? ({ label: t("Notifications.titleApproved"), type: "success" } as const)
        : ({ label: t("Notifications.titleDeclined"), type: "warning" } as const);
    case "event_update":
      return {
        label: t(
          message.operation === "reminders"
            ? "Notifications.titleReminder"
            : "Notifications.titleUpdate"
        ),
        type: "info",
      } as const;
  }
}

export async function renderPersonalAppriseBody(
  message: NotificationMessage,
  locale: Locale,
  tier: RecipientTier,
  liveEvent: LiveEventPrivacy,
  provider: string | null = null
): Promise<{ title: string; type: "success" | "warning" | "info"; body: string } | null> {
  if (message.kind === "connection_verification") return null;
  const t = await getTranslator(locale);
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
  const dashboardUrl = `${appUrl}/dashboard`;
  const eventUrl = `${appUrl}/e/${liveEvent.slug}`;
  const isPublicTitle = liveEvent.passwordHash === null && isEventTitlePublic(liveEvent);
  const details: {
    operation: keyof typeof SHARED_COPY | "host_alerts";
    guestName?: string;
    note?: string;
    shortNote?: string;
    counts?: string;
    editToken?: string;
    update?: string;
    fullUpdate?: string;
  } = messageDetails(message, t);
  const { operation, editToken } = details;

  // The registry decides which of these fields the tier may see.
  const fields = projectAppriseTierPayload(
    tier,
    operation,
    {
      event_title: liveEvent.title,
      event_slug: liveEvent.slug,
      guest_name: details.guestName,
      guest_note: details.shortNote && ` "${details.shortNote}"`,
      rsvp_status_counts: details.counts,
      update_body: details.update,
      private_rsvp_link: editToken && `${eventUrl}/rsvp?token=${editToken}`,
      manage_notifications_link: editToken && `${eventUrl}/notifications?token=${editToken}`,
      dashboard_link: dashboardUrl,
    },
    isPublicTitle
  );
  const title = fields.event_title ?? "";

  const { label, type } = messageMeta(message, t);
  if (tier === "private") {
    const meta = { title: title ? label + " · " + title : label, type };
    const guestName = fields.guest_name ?? "";
    switch (message.kind) {
      case "host_alert":
        return {
          ...meta,
          body:
            t("Telegram.hostAlert", {
              guestName,
              eventTitle: title,
              note: fields.guest_note ?? "",
              counts: fields.rsvp_status_counts ?? "",
              guestListUrl: fields.event_slug ? `${eventUrl}#guests` : "",
            }) + (fields.dashboard_link ? `\n${fields.dashboard_link}` : ""),
        };
      case "confirmation":
        return {
          ...meta,
          body:
            t("Telegram.confirmation", {
              guestName,
              eventTitle: title,
              editUrl: fields.private_rsvp_link ?? "",
            }) +
            (fields.manage_notifications_link
              ? `\n${t("Ui.Notifications.manageEvent")}: ${fields.manage_notifications_link}`
              : ""),
        };
      case "approval":
        return {
          ...meta,
          body: t("Telegram.approval", {
            eventTitle: title,
            guestName,
            decision: t(message.options.approved ? "Telegram.approved" : "Telegram.declined"),
            message: fields.update_body
              ? t("Telegram.hostMessage", { message: fields.update_body })
              : "",
          }),
        };
      case "event_update":
        return {
          ...meta,
          body: t("Telegram.blast", {
            eventTitle: title,
            message: fields.update_body ?? "",
            eventUrl: fields.event_slug ? eventUrl : "",
          }),
        };
    }
  }

  let notice: string;
  // Our own wording, which the check below must not mistake for a guest's name or note.
  let allowedBoilerplate: string[] | undefined;
  if (operation === "host_alerts") {
    if (title && fields.rsvp_status_counts) {
      notice = `${title}\n${fields.rsvp_status_counts}`;
    } else {
      notice = t("Ui.Notifications.privateAlert");
      allowedBoilerplate = [notice];
    }
  } else if (title) {
    const key = `Notifications.${SHARED_COPY[operation]}Title` as const;
    notice = t(key, { eventTitle: title });
    allowedBoilerplate = t(key, { eventTitle: "\u0000" }).split("\u0000");
  } else {
    notice = t(`Notifications.${SHARED_COPY[operation]}Private`);
    allowedBoilerplate = [notice];
  }
  const body = `${notice}\n${fields.dashboard_link ?? dashboardUrl}`;
  const heading = title || SITE_NAME;
  const payload = {
    title: mentionSafe(provider, heading),
    body: mentionSafe(provider, body),
    type,
  };
  const context = {
    isPublicTitle,
    expectedDashboardUrl: dashboardUrl,
    eventTitle: liveEvent.title,
    eventSlug: liveEvent.slug,
    guestName: details.guestName,
    guestNote: details.note,
    updateBody: details.update,
    rsvpStatusCounts: details.counts,
    editToken,
    extraFragments: [
      { violation: "guest_note", value: details.shortNote },
      { violation: "update_body", value: details.fullUpdate },
    ],
    allowedBoilerplate,
  } satisfies Parameters<typeof assertSharedPayloadSafe>[1];
  // Inspect each field independently so boilerplate and the allowed dashboard
  // link in one field cannot mask an unauthorized fragment in another.
  const check = (value: string, isHeading: boolean, eventTitle = liveEvent.title) =>
    assertSharedPayloadSafe(value, {
      ...context,
      eventTitle,
      allowedBoilerplate: isHeading ? (title ? [] : [SITE_NAME]) : allowedBoilerplate,
    });
  for (const [raw, output, isHeading] of [
    [heading, payload.title, true],
    [body, payload.body, false],
  ] as const) {
    const original = check(raw, isHeading);
    const safe =
      original.ok && output !== raw
        ? check(
            output,
            isHeading,
            isPublicTitle ? mentionSafe(provider, liveEvent.title) : liveEvent.title
          )
        : original;
    if (!safe.ok) {
      logger.warn("notifications.shared_privacy_blocked", { violation: safe.violation });
      return null;
    }
  }
  return payload;
}
