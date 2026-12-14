import { sendGateway, gatewayConfig } from "@/lib/apprise/gateways";
import {
  hasConfiguredWhatsAppTemplates,
  renderNotificationMessageForWhatsApp,
  sendWhatsAppTemplate,
} from "@/lib/apprise/whatsapp";
import "server-only";
import type { Locale } from "@/i18n/config";
import { getTranslator } from "@/i18n/server";
import { getSystemConfigMap } from "@/lib/config";
import {
  startDeliveryDiagnostic,
  type DeliveryDiagnosticCategory,
} from "@/lib/delivery-diagnostics";
import {
  AppriseBuilderError,
  buildTelegramGatewayUrl,
  TELEGRAM_PRIVATE_CHAT_ID_PATTERN,
} from "@/lib/apprise/builders";
import { sendAppriseNotificationWithSignal } from "@/lib/apprise/client";
import { resolveAppriseConfig } from "@/lib/apprise/config";
import {
  resolveFreshTelegramAndAppriseConfig,
  resolveTelegramBotConfig,
  verifyTelegramPrivateChatWithSignal,
} from "@/lib/apprise/telegram";
import { getChannelDescriptor, projectPayloadFields } from "./channels";
import { unconfirmed } from "./transport";
import type { NotificationAdapter, NotificationMessage } from "./types";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";

function diagnosticCategory(message: NotificationMessage): DeliveryDiagnosticCategory {
  return message.kind === "connection_verification" ? "verification" : "event";
}

function requiresPrivateChatRecheck(message: NotificationMessage): boolean {
  return message.kind === "connection_verification" || message.kind === "confirmation";
}

/**
 * Render a Telegram notification with strict ADR 0008 per-operation payload-field
 * projection applied before formatting the message text.
 */
export async function renderTelegramMessage(
  message: NotificationMessage,
  locale: Locale,
  channel: "telegram" | "signal" = "telegram"
): Promise<{ body: string }> {
  const t = await getTranslator(locale);

  if (message.kind === "connection_verification") {
    const operation = message.purpose === "rsvp" ? "rsvp_proof" : "connection_verification";
    const projected = projectPayloadFields(channel, operation, {
      one_time_code: message.code,
    });
    return {
      body: t(
        message.purpose === "rsvp"
          ? "Notifications.rsvpVerificationBody"
          : "Notifications.verificationBody",
        { code: projected.one_time_code ?? "" }
      ),
    };
  }

  if (message.kind === "confirmation") {
    const { options } = message;
    const projected = projectPayloadFields(channel, "confirmation", {
      event_title: options.eventTitle,
      event_slug: options.eventSlug,
      guest_name: options.guestName,
      private_rsvp_link: `${APP_URL}/e/${options.eventSlug}/rsvp?token=${options.editToken}`,
      manage_notifications_link: `${APP_URL}/e/${options.eventSlug}/notifications?token=${options.editToken}`,
    });
    const base = t("Telegram.confirmation", {
      guestName: projected.guest_name ?? "",
      eventTitle: projected.event_title ?? "",
      editUrl: projected.private_rsvp_link ?? "",
    });
    const manageLine = projected.manage_notifications_link
      ? `\n${t("Ui.Notifications.manageEvent")}: ${projected.manage_notifications_link}`
      : "";
    return { body: `${base}${manageLine}` };
  }

  if (message.kind === "approval") {
    const { options } = message;
    const projected = projectPayloadFields(channel, "approval", {
      event_title: options.eventTitle,
      event_slug: options.eventSlug,
      guest_name: options.guestName,
      update_body: options.message ?? "",
    });
    const decision = t(options.approved ? "Telegram.approved" : "Telegram.declined");
    const msgStr = projected.update_body
      ? t("Telegram.hostMessage", { message: projected.update_body })
      : "";
    return {
      body: t("Telegram.approval", {
        eventTitle: projected.event_title ?? "",
        guestName: projected.guest_name ?? "",
        decision,
        message: msgStr,
      }),
    };
  }

  if (message.kind === "host_alert") {
    const { options } = message;
    const statusLabel = t(`Telegram.status.${options.status}`);
    const plusStr = options.plusOneCount > 0 ? ` +${options.plusOneCount}` : "";
    const trimmedNote = options.note?.trim();
    const rawNote = trimmedNote
      ? ` "${trimmedNote.slice(0, 60)}${trimmedNote.length > 60 ? "…" : ""}"`
      : "";
    const rawCounts = t("Telegram.counts", {
      status: statusLabel,
      plusStr,
      going: options.goingCount,
      maybe: options.maybeCount,
      no: options.noCount,
    });
    const projected = projectPayloadFields(channel, "host_alerts", {
      event_title: options.eventTitle,
      event_slug: options.eventSlug,
      guest_name: options.guestName,
      guest_note: rawNote,
      rsvp_status_counts: rawCounts,
      dashboard_link: `${APP_URL}/dashboard`,
    });
    return {
      body: t("Telegram.hostAlert", {
        guestName: projected.guest_name ?? "",
        eventTitle: projected.event_title ?? "",
        note: projected.guest_note ?? "",
        counts: projected.rsvp_status_counts ?? "",
        guestListUrl: projected.event_slug ? `${APP_URL}/e/${projected.event_slug}#guests` : "",
      }),
    };
  }

  const operation = message.operation ?? "updates";
  const projected = projectPayloadFields(channel, operation, {
    event_title: message.eventTitle,
    event_slug: message.eventSlug,
    update_body: message.smsBody ?? message.body,
  });
  return {
    body: t("Telegram.blast", {
      eventTitle: projected.event_title ?? "",
      message: projected.update_body ?? "",
      eventUrl: projected.event_slug ? `${APP_URL}/e/${projected.event_slug}` : "",
    }),
  };
}

/**
 * Create the Telegram notification adapter backed by the Apprise sidecar.
 * Enforces positive private chat IDs, `getChat` private-chat rechecks on sensitive
 * messages, fresh pre-submission `authorize({ botId })`, payload projection, and
 * diagnostics logging.
 */
export async function createTelegramNotificationAdapter(): Promise<NotificationAdapter> {
  let map: Record<string, string>;
  try {
    map = await getSystemConfigMap();
  } catch (err) {
    // Allow partial unit-test mocks of `@/lib/config` that only stub `getChannelConfig`.
    if (err instanceof Error && err.message.includes('No "getSystemConfigMap" export')) {
      map = {};
    } else {
      throw err;
    }
  }
  const appriseConfig = await resolveAppriseConfig(map);
  const telegramConfig = await resolveTelegramBotConfig(map);
  const available = appriseConfig.status === "configured" && telegramConfig.status === "configured";

  return {
    channel: "telegram",
    kinds: getChannelDescriptor("telegram").adapterKinds,
    available,
    async deliver(message, targets, context) {
      if (!available || telegramConfig.status !== "configured") {
        return targets.map(() => ({ status: "skipped" as const, reason: "unavailable" as const }));
      }

      const category = diagnosticCategory(message);
      const recheckChat = requiresPrivateChatRecheck(message);

      return Promise.all(
        targets.map(async (target) => {
          const chatId = target.destination.trim();
          if (!TELEGRAM_PRIVATE_CHAT_ID_PATTERN.test(chatId)) {
            return { status: "skipped" as const, reason: "invalid_destination" as const };
          }

          const { body } = await renderTelegramMessage(message, target.locale);
          const finishDiagnostic = startDeliveryDiagnostic("telegram", category, "apprise");

          const outcome = await context.run(async (signal) => {
            const { appriseConfig: appriseBefore, telegramConfig: botBefore } =
              await resolveFreshTelegramAndAppriseConfig();
            if (appriseBefore.status !== "configured" || botBefore.status !== "configured") {
              return { status: "skipped" as const, reason: "unavailable" as const };
            }
            if (target.authorize && !(await target.authorize({ botId: botBefore.botId }))) {
              return { status: "skipped" as const, reason: "unavailable" as const };
            }
            if (signal.aborted) return unconfirmed();

            let activeApprise = appriseBefore;
            let activeBot = botBefore;

            if (recheckChat) {
              const chatCheck = await verifyTelegramPrivateChatWithSignal(
                botBefore.botToken,
                chatId,
                signal
              );
              if (!chatCheck.ok) {
                return { status: "failed" as const, reason: "rejected" as const };
              }
              if (signal.aborted) return unconfirmed();

              const freshAfter = await resolveFreshTelegramAndAppriseConfig();
              if (
                freshAfter.appriseConfig.status !== "configured" ||
                freshAfter.telegramConfig.status !== "configured" ||
                freshAfter.telegramConfig.botId !== botBefore.botId
              ) {
                return { status: "skipped" as const, reason: "unavailable" as const };
              }
              if (
                target.authorize &&
                !(await target.authorize({ botId: freshAfter.telegramConfig.botId }))
              ) {
                return { status: "skipped" as const, reason: "unavailable" as const };
              }
              if (signal.aborted) return unconfirmed();

              activeApprise = freshAfter.appriseConfig;
              activeBot = freshAfter.telegramConfig;
            }

            let urls: string;
            try {
              urls = buildTelegramGatewayUrl({
                botToken: activeBot.botToken,
                chatId,
              });
            } catch (error) {
              if (error instanceof AppriseBuilderError) {
                return { status: "failed" as const, reason: "rejected" as const };
              }
              throw error;
            }

            return sendAppriseNotificationWithSignal(
              activeApprise,
              { urls, body, format: "text" },
              signal
            );
          }, unconfirmed);

          finishDiagnostic([outcome]);
          return outcome;
        })
      );
    },
  };
}

export async function createSignalNotificationAdapter(): Promise<NotificationAdapter> {
  const map = await getSystemConfigMap();
  return {
    channel: "signal",
    available:
      map.signal_enabled !== "false" &&
      !!map.apprise_signal_url &&
      !!(await gatewayConfig("signal", map)),
    kinds: getChannelDescriptor("signal").adapterKinds,
    async deliver(message, targets, context) {
      return Promise.all(
        targets.map(async (t) =>
          sendGateway({
            channel: "signal",
            to: t.destination,
            body: (await renderTelegramMessage(message, t.locale, "signal")).body,
            category: diagnosticCategory(message),
            context,
            authorize: t.authorize,
            requireEnabled: true,
          })
        )
      );
    },
  };
}

export async function createWhatsAppNotificationAdapter(
  options: { hostAlerts?: boolean; includeHostAlerts?: boolean } = {}
): Promise<NotificationAdapter> {
  let map: Record<string, string>;
  try {
    map = await getSystemConfigMap();
  } catch (err) {
    if (err instanceof Error && err.message.includes('No "getSystemConfigMap" export')) {
      map = {};
    } else {
      throw err;
    }
  }
  const available =
    map.whatsapp_enabled !== "false" &&
    !!map.apprise_whatsapp_url &&
    !!(await gatewayConfig("whatsapp", map)) &&
    hasConfiguredWhatsAppTemplates(map, options);

  return {
    channel: "whatsapp",
    available,
    kinds: getChannelDescriptor("whatsapp").adapterKinds,
    async deliver(message, targets, context) {
      if (!available) {
        return targets.map(() => ({ status: "skipped" as const, reason: "unavailable" as const }));
      }
      return Promise.all(
        targets.map(async (t) => {
          const rendered = await renderNotificationMessageForWhatsApp(message, t.locale);
          if (!rendered) {
            return { status: "skipped" as const, reason: "unsupported" as const };
          }
          return sendWhatsAppTemplate({
            operation: rendered.operation,
            to: t.destination,
            locale: t.locale,
            params: rendered.params,
            summaryBody: rendered.summaryBody,
            category: diagnosticCategory(message),
            context,
            authorize: t.authorize,
          });
        })
      );
    },
  };
}
