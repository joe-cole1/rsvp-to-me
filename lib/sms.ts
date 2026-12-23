import { gatewayConfig, sendGateway } from "./apprise/gateways";
import { createTransportContext } from "./notifications/transport";
import { recordMissingCountryCode } from "./delivery-diagnostics";
import { normalizePhone } from "./phone";
import { logger, safeErrorFields } from "@/lib/logger";
import { DEFAULT_LOCALE, type Locale } from "@/i18n/config";
import { getTranslator } from "@/i18n/server";
import { smsConfig } from "./delivery-config";
import { isChannelEnabled, getSystemConfigMap } from "./config";
import { AddRsvpSchema } from "./schemas";
import { getChannelDescriptor } from "./notifications/channels";
import type {
  AttemptOutcome,
  ApprovalMessage,
  ConfirmationMessage,
  HostAlertMessage,
  NotificationAdapter,
  NotificationMessage,
} from "./notifications/types";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";

/** A failed read falls back to the environment, so SMS can't stop the other channels. */
async function readSmsConfigMap(): Promise<Record<string, string>> {
  try {
    return await getSystemConfigMap();
  } catch (err) {
    logger.error("sms.config_failed", safeErrorFields(err));
    return {};
  }
}

async function resolveSmsConfig() {
  const map = await readSmsConfigMap();
  return { ...smsConfig(map), disabled: map.sms_enabled === "false" };
}

async function send(
  to: string,
  body: string,
  category: "account" | "event" | "invitation" = "event",
  saved?: Awaited<ReturnType<typeof resolveSmsConfig>>
) {
  const config = saved ?? (await resolveSmsConfig());
  if (config.apprise) {
    const result = await sendGateway({
      channel: "sms",
      to: normalizePhone(to),
      body,
      category,
      context: createTransportContext(),
      requireEnabled: category !== "account",
    });
    if (result.status !== "accepted") throw new Error("SMS submission not confirmed");
    return;
  }
  if (config.provider === "retired") {
    logger.warn("sms.retired_transport_blocked");
    throw new Error("SMS transport retired");
  }
  if (category === "invitation") throw new Error("SMS invitation unavailable");
  if (process.env.NODE_ENV !== "production") {
    console.log("[sms:dev]", { to, body });
  } else {
    logger.warn("sms.unconfigured");
    throw new Error("SMS transport unconfigured");
  }
}

/**
 * Send a real SMS test using the saved effective Apprise configuration only.
 * Only positive gateway acceptance qualifies for legacy Twilio cleanup.
 */
export async function sendSavedEffectiveSmsTestNoFallback(
  to: string,
  map: Record<string, string>,
  locale: Locale = DEFAULT_LOCALE
): Promise<{ success: boolean }> {
  const config = smsConfig(map);
  if (!config.apprise) {
    return { success: false };
  }
  const t = await getTranslator(locale);
  const result = await sendGateway({
    channel: "sms",
    to: normalizePhone(to),
    body: t("Sms.test"),
    category: "admin_test",
    context: createTransportContext(),
    configMap: map,
  });
  return { success: result.status === "accepted" };
}

async function renderConfirmationSms(opts: ConfirmationMessage["options"] & { locale: Locale }) {
  const t = await getTranslator(opts.locale);
  const editUrl = `${APP_URL}/e/${opts.eventSlug}/rsvp?token=${opts.editToken}`;
  const statusLabel = t(`Sms.status.${opts.status}`) + (opts.status === "GOING" ? " ✓" : "");
  return (
    t("Sms.confirmation", {
      guestName: opts.guestName,
      status: statusLabel,
      eventTitle: opts.eventTitle,
      editUrl,
    }) +
    "\n" +
    t("Ui.Notifications.manageEvent") +
    ": " +
    `${APP_URL}/e/${opts.eventSlug}/notifications?token=${opts.editToken}`
  );
}

export async function sendMagicLinkSms(to: string, link: string, locale: Locale, code?: string) {
  const config = await resolveSmsConfig();
  if (config.disabled) throw new Error("SMS disabled");
  const t = await getTranslator(locale);
  return send(
    to,
    code ? t("Sms.magicLink", { link, code }) : t("Sms.verificationLink", { link }),
    "account",
    config
  );
}

export async function sendEventInviteSms(
  to: string,
  opts: {
    locale: Locale;
    hostName: string;
    eventTitle: string;
    rsvpBaseUrl: string;
    maybeEnabled?: boolean;
  }
) {
  if (!(await isChannelEnabled("sms"))) throw new Error("SMS invitation unavailable");
  const t = await getTranslator(opts.locale);
  const config = await resolveSmsConfig();
  return send(
    to,
    t("Sms.invite", {
      hostName: opts.hostName,
      eventTitle: opts.eventTitle,
      rsvpUrl: opts.rsvpBaseUrl,
    }),
    "invitation",
    config
  );
}

async function renderBlastSms(opts: {
  locale: Locale;
  eventTitle: string;
  eventSlug: string;
  message: string;
  hostName: string;
}) {
  const t = await getTranslator(opts.locale);
  return t("Sms.blast", {
    hostName: opts.hostName,
    eventTitle: opts.eventTitle,
    message: opts.message,
    eventUrl: `${APP_URL}/e/${opts.eventSlug}`,
  });
}

export async function createSmsNotificationAdapter(): Promise<NotificationAdapter> {
  const map = await readSmsConfigMap();
  const config = smsConfig(map);
  const appriseReady = config.apprise && !!(await gatewayConfig("sms", map));
  if (config.provider === "retired") {
    logger.warn("sms.retired_transport_blocked");
  }
  return {
    channel: "sms",
    kinds: getChannelDescriptor("sms").adapterKinds,
    available: (await isChannelEnabled("sms")) && appriseReady,
    async deliver(message, targets, context) {
      const category =
        message.kind === "connection_verification" ? ("verification" as const) : ("event" as const);
      const outcomes = await Promise.all(
        targets.map(async (target): Promise<AttemptOutcome> => {
          const parsed = AddRsvpSchema.shape.guestPhone.safeParse(target.destination);
          if (!parsed.success || !parsed.data)
            return { status: "skipped" as const, reason: "invalid_destination" as const };
          if (!appriseReady) {
            return { status: "skipped" as const, reason: "unavailable" as const };
          }
          const body = await renderNotificationSms(message, target.locale);
          return sendGateway({
            channel: "sms",
            to: normalizePhone(parsed.data),
            body,
            category,
            context,
            authorize: target.authorize,
            requireEnabled: true,
          });
        })
      );
      // Reminders have nobody to report to, so the delivery log is where this shows.
      if (outcomes.some(({ reason }) => reason === "invalid_destination"))
        recordMissingCountryCode(category);
      return outcomes;
    },
  };
}

async function renderApprovalSms(opts: ApprovalMessage["options"] & { locale: Locale }) {
  const t = await getTranslator(opts.locale);
  const statusStr = t(opts.approved ? "Sms.approved" : "Sms.declined");
  const msgStr = opts.message ? t("Sms.hostMessage", { message: opts.message }) : "";
  return t("Sms.approval", { eventTitle: opts.eventTitle, decision: statusStr, message: msgStr });
}

async function renderHostAlertSms(opts: HostAlertMessage["options"] & { locale: Locale }) {
  const t = await getTranslator(opts.locale);
  const statusLabel = t(`Sms.status.${opts.status}`);
  const plusStr = opts.plusOneCount > 0 ? ` +${opts.plusOneCount}` : "";
  const noteStr = opts.note?.trim()
    ? ` "${opts.note.trim().slice(0, 60)}${opts.note.trim().length > 60 ? "…" : ""}"`
    : "";
  const guestListUrl = `${APP_URL}/e/${opts.eventSlug}#guests`;
  return t("Sms.hostAlert", {
    guestName: opts.guestName,
    plusStr,
    status: statusLabel,
    eventTitle: opts.eventTitle,
    note: noteStr,
    guestListUrl,
  });
}

async function renderNotificationSms(message: NotificationMessage, locale: Locale) {
  if (message.kind === "confirmation") return renderConfirmationSms({ ...message.options, locale });
  if (message.kind === "approval") return renderApprovalSms({ ...message.options, locale });
  if (message.kind === "host_alert") return renderHostAlertSms({ ...message.options, locale });
  const t = await getTranslator(locale);
  if (message.kind === "connection_verification")
    return t(
      message.purpose === "rsvp"
        ? "Notifications.rsvpVerificationBody"
        : "Notifications.verificationBody",
      { code: message.code }
    );
  return renderBlastSms({
    locale,
    eventTitle: message.eventTitle,
    eventSlug: message.eventSlug,
    message: message.smsBody ?? message.body,
    hostName: message.hostName ?? t("Email.yourHost"),
  });
}

export async function sendAccountSms(to: string, body: string) {
  return send(to, body, "account");
}
