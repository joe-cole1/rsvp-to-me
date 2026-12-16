import "server-only";
import { getRequestTranslator } from "@/i18n/server";
import {
  resolveEffectiveEmailProvider,
  resolveEffectiveSmsProvider,
} from "@/lib/delivery-policy.cjs";
import { z } from "zod";
import { decryptConfigStrict, encryptConfig } from "@/lib/crypto";
import { getFreshSystemConfigMap } from "@/lib/config";
import {
  startDeliveryDiagnostic,
  type DeliveryDiagnosticCategory,
} from "@/lib/delivery-diagnostics";
import type { AttemptOutcome, TransportContext, DeliveryTarget } from "@/lib/notifications/types";
import { unconfirmed } from "@/lib/notifications/transport";
import { sendAppriseNotificationWithSignal } from "./client";
import { resolveAppriseConfig, validateAppriseApiUrl } from "./config";
import {
  buildWhatsAppTemplateUrl,
  isValidWhatsAppTemplateName,
  WHATSAPP_GATEWAY_PATTERN,
  WHATSAPP_TEMPLATE_LANGUAGES,
  type WhatsAppTemplateLanguage,
} from "./builders";

export const gateways = ["email", "sms", "signal", "whatsapp"] as const;
export type Gateway = (typeof gateways)[number];
type MapConfig = Record<string, string>;
export const gatewayKey = (channel: Gateway) => `apprise_${channel}_url`;
const phone = /^\+[1-9]\d{6,14}$/;
const mail = z.email();
function mailbox(raw: string) {
  const value = raw.match(/^[^<>\r\n,;]*<([^<>]+)>$/)?.[1] ?? raw;
  if (!mail.safeParse(value).success || /[\r\n]/.test(raw)) throw new Error("Invalid address");
  return encodeURIComponent(value);
}
export function smsProvider(map: MapConfig) {
  return resolveEffectiveSmsProvider(map, process.env).provider;
}
export function validateGateway(channel: Gateway, raw: string) {
  if (!raw || raw.length > 2048 || /[\s,;#\x00-\x1f\\]/.test(raw)) return false;
  if (channel === "sms")
    return /^(?:twilio:\/\/AC[0-9a-fA-F]{32}:[a-zA-Z0-9]{32}@|msgbird:\/\/[a-zA-Z0-9]{25}\/)[+][1-9]\d{6,14}$/.test(
      raw
    );
  if (channel === "whatsapp") return WHATSAPP_GATEWAY_PATTERN.test(raw);
  const match = raw.match(
    /^(mailtos|signals?):\/\/(?:((?:[\w.~-]|%[\da-fA-F]{2})+):((?:[\w.~-]|%[\da-fA-F]{2})+)@)?([a-zA-Z0-9.-]+(?::\d{1,5})?)(.*)$/
  );
  if (!match) return false;
  const [, scheme, user, password, host, suffix] = match;
  try {
    if (user && /[\x00-\x1f\x7f]/.test(decodeURIComponent(user + password))) return false;
  } catch {
    return false;
  }
  if (!validateAppriseApiUrl(`${scheme === "signal" ? "http" : "https"}://${host}`).ok)
    return false;
  return channel === "signal"
    ? scheme.startsWith("signal") && phone.test(suffix.slice(1)) && suffix.startsWith("/")
    : scheme === "mailtos" && /^\?mode=(ssl|starttls)$/.test(suffix);
}
export function sealGateway(channel: Gateway, raw: string, server: string) {
  if (!validateGateway(channel, raw)) throw new Error("Invalid gateway");
  return encryptConfig(JSON.stringify({ server, channel, raw }));
}
export async function gatewayConfig(channel: Gateway, map: MapConfig) {
  const api = await resolveAppriseConfig(map);
  if (api.status !== "configured") return null;
  const key = gatewayKey(channel);
  let raw = "";
  try {
    if (map[key]) {
      const stored = z
        .object({ server: z.string(), channel: z.literal(channel), raw: z.string() })
        .parse(JSON.parse(decryptConfigStrict(map[key])));
      if (stored.server !== api.url) return null;
      raw = stored.raw;
    } else if (channel === "email" || channel === "sms") {
      const env = validateAppriseApiUrl(process.env.APPRISE_API_URL ?? "");
      if (!env.ok || env.url !== api.url) return null;
      raw =
        (channel === "email"
          ? process.env.APPRISE_EMAIL_URL
          : process.env.APPRISE_SMS_URL
        )?.trim() ?? "";
    }
    return validateGateway(channel, raw) ? { api, raw } : null;
  } catch {
    return null;
  }
}
export type GatewayMail = { subject: string; html: string; from: string; replyTo?: string };
export function gatewayRequest(
  channel: Gateway,
  raw: string,
  to: string,
  body: string,
  mail?: GatewayMail
) {
  if (!validateGateway(channel, raw)) throw new Error("Invalid gateway");
  if (channel === "email") {
    if (!mail || /[\r\n]/.test(mail.subject)) throw new Error("Invalid mail");
    const [base, mode] = raw.split("?");
    const urls =
      base +
      "/" +
      mailbox(to) +
      "?" +
      mode +
      "&from=" +
      mailbox(mail.from) +
      (mail.replyTo ? "&reply=" + mailbox(mail.replyTo) : "") +
      "&overflow=upstream";
    // Apprise generates its alternative from visible HTML text and drops button hrefs.
    const html = mail.html.replace(
      /<a\b[^>]*\bhref="(https?:\/\/[^"]+)"[^>]*>[\s\S]*?<\/a>/gi,
      (anchor, href: string) =>
        anchor.includes(">" + href + "<")
          ? anchor
          : anchor +
            '<span style="display:block;overflow-wrap:anywhere">' +
            href.replaceAll("<", "&lt;").replaceAll(">", "&gt;") +
            "</span>"
    );
    return { urls, body: html, title: mail.subject, format: "html" as const };
  }
  if (!phone.test(to)) throw new Error("Invalid phone");
  if (channel === "whatsapp") {
    return {
      urls: buildWhatsAppTemplateUrl({
        gatewayRaw: raw,
        to,
        templateName: "hello_world",
        language: "en_US",
        params: [],
      }),
      body,
      format: "text" as const,
    };
  }
  return { urls: raw + "/" + to + "?overflow=upstream", body, format: "text" as const };
}
export async function sendGateway(input: {
  channel: Gateway;
  to: string;
  body: string;
  mail?: GatewayMail;
  category: DeliveryDiagnosticCategory;
  context: TransportContext;
  authorize?: DeliveryTarget["authorize"];
  requireEnabled?: boolean;
  configMap?: Record<string, string>;
}): Promise<AttemptOutcome> {
  const { channel, to, body, category, context, authorize } = input;
  const skip: AttemptOutcome = { status: "skipped", reason: "unavailable" };
  if (channel === "whatsapp" && category !== "admin_test") return skip;
  let finish: ReturnType<typeof startDeliveryDiagnostic> | undefined;
  const result = await context.run<AttemptOutcome>(async (signal) => {
    const map = input.configMap ?? (await getFreshSystemConfigMap());
    if (
      category !== "admin_test" &&
      ((input.requireEnabled && map[channel + "_enabled"] === "false") ||
        (channel === "sms" &&
          resolveEffectiveSmsProvider(map, process.env).provider !== "apprise") ||
        (channel === "email" &&
          resolveEffectiveEmailProvider(map, process.env).provider !== "apprise"))
    )
      return skip;
    const cfg = await gatewayConfig(channel, map);
    if (!cfg) return skip;
    if (authorize && !(await authorize())) return skip;
    if (signal.aborted) return unconfirmed();
    if (channel !== "email" && !phone.test(to))
      return { status: "skipped", reason: "invalid_destination" };
    let request;
    try {
      if (channel === "whatsapp") {
        const testTemplate = map.whatsapp_template_test?.trim() || "hello_world";
        if (!isValidWhatsAppTemplateName(testTemplate)) {
          return { status: "failed", reason: "rejected" };
        }
        const configuredLang = map.whatsapp_template_lang?.trim();
        const language: WhatsAppTemplateLanguage =
          configuredLang &&
          (WHATSAPP_TEMPLATE_LANGUAGES as readonly string[]).includes(configuredLang)
            ? (configuredLang as WhatsAppTemplateLanguage)
            : "en_US";
        request = {
          urls: buildWhatsAppTemplateUrl({
            gatewayRaw: cfg.raw,
            to,
            templateName: testTemplate,
            language,
            params: [],
          }),
          body: (await getRequestTranslator())("Ui.Notifications.testNotice"),
          format: "text" as const,
        };
      } else {
        request = gatewayRequest(channel, cfg.raw, to, body, input.mail);
      }
    } catch {
      return { status: "failed", reason: "rejected" };
    }
    finish = startDeliveryDiagnostic(channel, category, "apprise");
    return sendAppriseNotificationWithSignal(cfg.api, request, signal);
  }, unconfirmed);
  finish?.([result]);
  return result;
}
