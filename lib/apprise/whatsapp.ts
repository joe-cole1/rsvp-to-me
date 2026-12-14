import "server-only";
import type { Locale } from "@/i18n/config";
import { getTranslator } from "@/i18n/server";
import { getFreshSystemConfigMap } from "@/lib/config";
import {
  startDeliveryDiagnostic,
  type DeliveryDiagnosticCategory,
} from "@/lib/delivery-diagnostics";
import { projectPayloadFields } from "@/lib/notifications/channels";
import { unconfirmed } from "@/lib/notifications/transport";
import type {
  AttemptOutcome,
  DeliveryTarget,
  NotificationMessage,
  TransportContext,
} from "@/lib/notifications/types";
import {
  buildWhatsAppTemplateUrl,
  isValidWhatsAppTemplateName,
  sanitizeWhatsAppParam,
  WHATSAPP_PHONE_PATTERN,
  WHATSAPP_TEMPLATE_LANGUAGES,
  WHATSAPP_TEMPLATE_NAME_PATTERN,
  type WhatsAppTemplateLanguage,
} from "./builders";
import { sendAppriseNotificationWithSignal } from "./client";
import { gatewayConfig } from "./gateways";

export {
  buildWhatsAppTemplateUrl,
  isValidWhatsAppTemplateName,
  sanitizeWhatsAppParam,
  WHATSAPP_TEMPLATE_LANGUAGES,
  WHATSAPP_TEMPLATE_NAME_PATTERN,
  type WhatsAppTemplateLanguage,
};

export const WHATSAPP_OPERATIONS = [
  "invitation",
  "confirmation",
  "approval",
  "updates",
  "reminders",
  "host_alerts",
] as const;

export type WhatsAppOperation = (typeof WHATSAPP_OPERATIONS)[number];

export const WHATSAPP_TEMPLATE_KEYS = {
  invitation: "whatsapp_template_invitation",
  confirmation: "whatsapp_template_confirmation",
  approval: "whatsapp_template_approval",
  updates: "whatsapp_template_updates",
  reminders: "whatsapp_template_reminders",
  host_alerts: "whatsapp_template_host_alerts",
  test: "whatsapp_template_test",
} as const;

const LOCALE_TO_WHATSAPP_LANG: Record<Locale, WhatsAppTemplateLanguage> = {
  "en-US": "en_US",
  "de-DE": "de_DE",
  "es-ES": "es_ES",
  "nl-NL": "nl_NL",
};

const DEFAULT_TEST_TEMPLATE = "hello_world";

export function resolveWhatsAppTemplateLanguage(
  map: Record<string, string>,
  locale: Locale
): WhatsAppTemplateLanguage {
  const mode = map.whatsapp_template_lang_mode === "fixed" ? "fixed" : "recipient";
  if (mode === "fixed") {
    const configured = map.whatsapp_template_lang?.trim();
    if (configured && (WHATSAPP_TEMPLATE_LANGUAGES as readonly string[]).includes(configured)) {
      return configured as WhatsAppTemplateLanguage;
    }
    return "en_US";
  }
  return LOCALE_TO_WHATSAPP_LANG[locale] ?? "en_US";
}

export function getWhatsAppTemplateName(
  map: Record<string, string>,
  operation: WhatsAppOperation | "test"
): string | null {
  const raw = map[WHATSAPP_TEMPLATE_KEYS[operation]]?.trim() ?? "";
  if (!raw) {
    return operation === "test" ? DEFAULT_TEST_TEMPLATE : null;
  }
  return isValidWhatsAppTemplateName(raw) ? raw : null;
}

export function hasConfiguredWhatsAppTemplates(
  map: Record<string, string>,
  options: { hostAlerts?: boolean; includeHostAlerts?: boolean } = {}
): boolean {
  if (map.whatsapp_enabled === "false") return false;
  if (options.hostAlerts) {
    return getWhatsAppTemplateName(map, "host_alerts") !== null;
  }
  const ops = options.includeHostAlerts
    ? (["confirmation", "approval", "updates", "reminders", "host_alerts"] as const)
    : (["confirmation", "approval", "updates", "reminders"] as const);
  return ops.some((op) => getWhatsAppTemplateName(map, op) !== null);
}

export async function renderWhatsAppTemplateParams(
  operation: WhatsAppOperation,
  locale: Locale,
  data: {
    eventTitle?: string;
    guestName?: string;
    updateBody?: string;
    rsvpStatusCounts?: string;
  }
): Promise<{ params: string[]; summaryBody: string }> {
  const t = await getTranslator(locale);
  const nextStepHint = t(`WhatsApp.hints.${operation}`);

  const projected = projectPayloadFields("whatsapp", operation, {
    event_title: data.eventTitle ? sanitizeWhatsAppParam(data.eventTitle, 160) : undefined,
    guest_name: data.guestName ? sanitizeWhatsAppParam(data.guestName, 120) : undefined,
    update_body: data.updateBody ? sanitizeWhatsAppParam(data.updateBody, 500) : undefined,
    rsvp_status_counts: data.rsvpStatusCounts
      ? sanitizeWhatsAppParam(data.rsvpStatusCounts, 160)
      : undefined,
    next_step_hint: sanitizeWhatsAppParam(nextStepHint, 200),
  });

  switch (operation) {
    case "invitation":
    case "confirmation":
    case "approval": {
      const params = [
        projected.guest_name ?? t("WhatsApp.fallbackGuest"),
        projected.event_title ?? t("WhatsApp.fallbackEvent"),
        projected.next_step_hint ?? nextStepHint,
      ];
      return { params, summaryBody: params.join(" · ") };
    }
    case "updates": {
      const params = [
        projected.event_title ?? t("WhatsApp.fallbackEvent"),
        projected.update_body ?? t("WhatsApp.fallbackUpdate"),
        projected.next_step_hint ?? nextStepHint,
      ];
      return { params, summaryBody: params.join(" · ") };
    }
    case "reminders": {
      const params = [
        projected.event_title ?? t("WhatsApp.fallbackEvent"),
        projected.next_step_hint ?? nextStepHint,
      ];
      return { params, summaryBody: params.join(" · ") };
    }
    case "host_alerts": {
      const params = [
        projected.event_title ?? t("WhatsApp.fallbackEvent"),
        projected.rsvp_status_counts ?? "—",
        projected.next_step_hint ?? nextStepHint,
      ];
      return { params, summaryBody: params.join(" · ") };
    }
  }
}

export function resolveMessageWhatsAppOperation(
  message: NotificationMessage
): WhatsAppOperation | null {
  switch (message.kind) {
    case "confirmation":
      return "confirmation";
    case "approval":
      return "approval";
    case "host_alert":
      return "host_alerts";
    case "event_update":
      return message.operation === "reminders" ? "reminders" : "updates";
    case "connection_verification":
      return null;
  }
}

export async function renderNotificationMessageForWhatsApp(
  message: NotificationMessage,
  locale: Locale
): Promise<{ operation: WhatsAppOperation; params: string[]; summaryBody: string } | null> {
  const operation = resolveMessageWhatsAppOperation(message);
  if (!operation) return null;
  const t = await getTranslator(locale);

  if (message.kind === "confirmation") {
    const rendered = await renderWhatsAppTemplateParams("confirmation", locale, {
      eventTitle: message.options.eventTitle,
      guestName: message.options.guestName,
    });
    return { operation, ...rendered };
  }
  if (message.kind === "approval") {
    const rendered = await renderWhatsAppTemplateParams("approval", locale, {
      eventTitle: message.options.eventTitle,
      guestName: message.options.guestName,
    });
    return { operation, ...rendered };
  }
  if (message.kind === "host_alert") {
    const { options } = message;
    const statusLabel = t(`Telegram.status.${options.status}`);
    const plusStr = options.plusOneCount > 0 ? ` +${options.plusOneCount}` : "";
    const counts = t("Telegram.counts", {
      status: statusLabel,
      plusStr,
      going: options.goingCount,
      maybe: options.maybeCount,
      no: options.noCount,
    });
    const rendered = await renderWhatsAppTemplateParams("host_alerts", locale, {
      eventTitle: options.eventTitle,
      rsvpStatusCounts: counts,
    });
    return { operation, ...rendered };
  }
  if (message.kind === "event_update") {
    const rendered = await renderWhatsAppTemplateParams(operation, locale, {
      eventTitle: message.eventTitle,
      updateBody: message.smsBody ?? message.body,
    });
    return { operation, ...rendered };
  }
  return null;
}

export async function sendWhatsAppTemplate(input: {
  operation: WhatsAppOperation | "test";
  to: string;
  locale: Locale;
  params: readonly string[];
  summaryBody: string;
  category: DeliveryDiagnosticCategory;
  context: TransportContext;
  authorize?: DeliveryTarget["authorize"];
}): Promise<AttemptOutcome> {
  const skip: AttemptOutcome = { status: "skipped", reason: "unavailable" };
  if (!WHATSAPP_PHONE_PATTERN.test(input.to)) {
    return { status: "skipped", reason: "invalid_destination" };
  }
  let finish: ReturnType<typeof startDeliveryDiagnostic> | undefined;
  const result = await input.context.run<AttemptOutcome>(async (signal) => {
    const map = await getFreshSystemConfigMap();
    if (input.category !== "admin_test" && map.whatsapp_enabled === "false") {
      return skip;
    }
    const cfg = await gatewayConfig("whatsapp", map);
    if (!cfg) return skip;
    const templateName = getWhatsAppTemplateName(map, input.operation);
    if (!templateName) return skip;
    if (input.authorize && !(await input.authorize())) return skip;
    if (signal.aborted) return unconfirmed();

    const language = resolveWhatsAppTemplateLanguage(map, input.locale);
    let urls: string;
    try {
      urls = buildWhatsAppTemplateUrl({
        gatewayRaw: cfg.raw,
        to: input.to,
        templateName,
        language,
        params: input.params,
      });
    } catch {
      return { status: "failed", reason: "rejected" };
    }
    finish = startDeliveryDiagnostic("whatsapp", input.category, "apprise");
    return sendAppriseNotificationWithSignal(
      cfg.api,
      { urls, body: input.summaryBody || templateName, format: "text" },
      signal
    );
  }, unconfirmed);
  finish?.([result]);
  return result;
}
