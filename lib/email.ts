import { DEFAULT_LOCALE, type Locale } from "@/i18n/config";
import { getTranslator } from "@/i18n/server";
import { createElement } from "react";
import nodemailer, { type SMTPTransportOptions } from "nodemailer";
import { createConnection } from "node:net";
import {
  startEmailDiagnostic,
  type EmailDiagnosticCategory,
  type EmailDiagnosticReason,
} from "./email-diagnostics";
import { decryptConfig } from "./crypto";
import { isChannelEnabled, getSystemConfigMap } from "./config";
import { appShellEmailTheme, resolveEmailTheme, type EmailThemeInput } from "./email-theme";
import { getEmailTemplateSettings, mergeWithDefaults } from "./email-settings";
import { renderEmail, substitutePlaceholders } from "@/emails/render";
import { mergedToggles, type TemplateId } from "@/emails/registry";
import type { EventEmailDetails } from "@/emails/components/DetailsCard";

import { InviteEmail } from "@/emails/templates/InviteEmail";
import { RsvpConfirmationEmail } from "@/emails/templates/RsvpConfirmationEmail";
import { ApprovalEmail } from "@/emails/templates/ApprovalEmail";
import { BlastEmail } from "@/emails/templates/BlastEmail";
import { HostRsvpAlertEmail } from "@/emails/templates/HostRsvpAlertEmail";
import { MagicLinkEmail } from "@/emails/templates/MagicLinkEmail";
import { WelcomeEmail } from "@/emails/templates/WelcomeEmail";
import { TestEmail } from "@/emails/templates/TestEmail";
import { CoHostInviteEmail } from "@/emails/templates/CoHostInviteEmail";
import { formatEventDateTime } from "./calendar";
import { AddRsvpSchema } from "./schemas";
import { createTransportContext, httpFailure, unconfirmed } from "./notifications/transport";
import type {
  AttemptOutcome,
  NotificationAdapter,
  NotificationMessage,
  DeliveryTarget,
} from "./notifications/types";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";

/**
 * Admin-editable copy (subject/body with {placeholders}) + structural toggles
 * for a template, resolved from SystemConfig at send time.
 */
async function templateCopy(
  id: TemplateId,
  vars: Record<string, string | undefined>,
  locale: Locale,
  linkOnly = false
) {
  const t = await getTranslator(locale);
  const overrides = await getEmailTemplateSettings(id);
  const merged = mergeWithDefaults(id, overrides, t, vars);
  // Profile contact verification shares this adapter but has no sign-in code.
  if (id === "magicLink" && linkOnly) {
    if (!overrides.subject) merged.subject = t("Email.magicLink.linkOnlySubject");
    if (!overrides.body) merged.body = t("Email.magicLink.linkOnlyBody");
  }
  return {
    subject: overrides.subject ? substitutePlaceholders(overrides.subject, vars) : merged.subject,
    body: overrides.body ? substitutePlaceholders(merged.body, vars) : merged.body,
    toggles: mergedToggles(id, overrides),
  };
}

const CLOUDFLARE_API_ORIGIN = "https://api.cloudflare.com";
const CLOUDFLARE_ACCOUNT_ID = /^[0-9a-f]{32}$/i;

/**
 * The Cloudflare Email REST send endpoint for an account, or `null` when the
 * value is not a Cloudflare account ID (32 hexadecimal characters). Every
 * `cloudflare_api` request URL is built here, so an administrator-supplied ID
 * can never add path segments, a query or a fragment to the request.
 */
export function cloudflareApiSendUrl(accountId: string | undefined): string | null {
  const id = accountId?.trim() ?? "";
  if (!CLOUDFLARE_ACCOUNT_ID.test(id)) return null;
  return `${CLOUDFLARE_API_ORIGIN}/client/v4/accounts/${id.toLowerCase()}/email/sending/send`;
}

export function isSafeWorkerUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== "https:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();

    // Block localhost and .local domains
    if (host === "localhost" || host.endsWith(".local")) {
      return false;
    }

    // Helper to check if an IPv4 octet list is private/loopback
    const isPrivateIpv4Octets = (o1: number, o2: number, o3: number, o4: number): boolean => {
      if (o1 > 255 || o2 > 255 || o3 > 255 || o4 > 255) return true; // Invalid format treated as unsafe

      // 127.0.0.0/8 (Loopback)
      if (o1 === 127) return true;
      // 0.0.0.0/8 (Broadcast/Local)
      if (o1 === 0) return true;
      // 10.0.0.0/8 (Private Class A)
      if (o1 === 10) return true;
      // 172.16.0.0/12 (Private Class B)
      if (o1 === 172 && o2 >= 16 && o2 <= 31) return true;
      // 192.168.0.0/16 (Private Class C)
      if (o1 === 192 && o2 === 168) return true;
      // 169.254.0.0/16 (Link-local)
      if (o1 === 169 && o2 === 254) return true;
      // 100.64.0.0/10 (Carrier-grade NAT)
      if (o1 === 100 && o2 >= 64 && o2 <= 127) return true;
      // 198.18.0.0/15 (Benchmark testing)
      if (o1 === 198 && o2 >= 18 && o2 <= 19) return true;

      return false;
    };

    const isPrivateIpv4 = (ip: string): boolean => {
      const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
      if (!match) return false;
      const [, o1, o2, o3, o4] = match.map(Number);
      return isPrivateIpv4Octets(o1, o2, o3, o4);
    };

    // Check if hostname is raw IPv4
    if (/^[0-9.]+$/.test(host)) {
      if (isPrivateIpv4(host)) return false;
    }

    // Check if hostname is raw IPv6
    if (host.includes(":")) {
      // Remove enclosing brackets if present
      const cleanIpv6 = host.replace(/[\[\]]/g, "");

      // Check for IPv4-mapped IPv6 (e.g. ::ffff:192.168.1.1 or ::ffff:7f00:1)
      if (cleanIpv6.startsWith("::ffff:")) {
        const ipv4Part = cleanIpv6.substring(7);
        if (ipv4Part.includes(".")) {
          if (isPrivateIpv4(ipv4Part)) return false;
        } else if (ipv4Part.includes(":")) {
          const parts = ipv4Part.split(":");
          if (parts.length === 2) {
            const part1 = parts[0].padStart(4, "0");
            const part2 = parts[1].padStart(4, "0");
            const o1 = parseInt(part1.substring(0, 2), 16);
            const o2 = parseInt(part1.substring(2, 4), 16);
            const o3 = parseInt(part2.substring(0, 2), 16);
            const o4 = parseInt(part2.substring(2, 4), 16);
            if (isPrivateIpv4Octets(o1, o2, o3, o4)) return false;
          }
        }
      }

      // IPv6 Loopback: ::1
      if (cleanIpv6 === "::1" || cleanIpv6 === "0:0:0:0:0:0:0:1" || cleanIpv6 === "::") {
        return false;
      }

      // Unique Local Addresses (ULA): fc00::/7
      if (cleanIpv6.startsWith("fc") || cleanIpv6.startsWith("fd")) {
        return false;
      }

      // Link-Local Addresses: fe80::/10
      if (
        cleanIpv6.startsWith("fe8") ||
        cleanIpv6.startsWith("fe9") ||
        cleanIpv6.startsWith("fea") ||
        cleanIpv6.startsWith("feb")
      ) {
        return false;
      }
    }

    return true;
  } catch {
    return false;
  }
}

type MailOpts = {
  to: string | string[];
  bcc?: string | string[];
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
};

type WorkerMailOpts = {
  from: string;
  to: string | string[];
  bcc?: string | string[];
  replyTo?: string;
  subject: string;
  html: string;
  text?: string;
};

async function resolveEmailConfig() {
  const configMap = await getSystemConfigMap();

  const from = configMap.email_from || process.env.EMAIL_FROM || "RSVP to Me <noreply@example.com>";

  let provider = configMap.email_provider;
  if (!provider) {
    if (process.env.CLOUDFLARE_WORKER_EMAIL_URL) {
      provider = "cloudflare";
    } else if (process.env.SMTP_HOST) {
      provider = "smtp";
    } else {
      provider = "console";
    }
  }

  const smtpHost = configMap.smtp_host || process.env.SMTP_HOST;
  const smtpPort = parseInt(configMap.smtp_port || process.env.SMTP_PORT || "587");
  const smtpSecure = (configMap.smtp_secure || process.env.SMTP_SECURE) === "true";
  const smtpUser = configMap.smtp_user || process.env.SMTP_USER;
  const smtpPass = decryptConfig(configMap.smtp_pass) || process.env.SMTP_PASS;

  const cfUrl = configMap.cloudflare_worker_email_url || process.env.CLOUDFLARE_WORKER_EMAIL_URL;
  const cfSecret =
    decryptConfig(configMap.cloudflare_worker_api_secret) ||
    process.env.CLOUDFLARE_WORKER_API_SECRET;
  const cfAccountId = configMap.cloudflare_account_id || process.env.CLOUDFLARE_ACCOUNT_ID;
  const cfApiToken =
    decryptConfig(configMap.cloudflare_api_token) || process.env.CLOUDFLARE_API_TOKEN;

  return {
    provider,
    from,
    smtp: {
      host: smtpHost,
      port: smtpPort,
      secure: smtpSecure,
      user: smtpUser,
      pass: smtpPass,
    },
    cloudflare: {
      url: cfUrl,
      secret: cfSecret,
      accountId: cfAccountId,
      apiToken: cfApiToken,
    },
  };
}

type SmtpConfig = Awaited<ReturnType<typeof resolveEmailConfig>>["smtp"];

function httpDiagnosticReason(status: number): EmailDiagnosticReason | undefined {
  if (status === 401 || status === 403) return "authentication";
  if (status === 408 || status === 504) return "timeout";
}

function getSmtpTransport(smtpConfig: SmtpConfig, signal?: AbortSignal, requireTls = false) {
  if (!smtpConfig.host) return null;
  const options: SMTPTransportOptions = {
    host: smtpConfig.host,
    port: smtpConfig.port,
    secure: smtpConfig.secure,
    auth: smtpConfig.user ? { user: smtpConfig.user, pass: smtpConfig.pass } : undefined,
  };
  if (requireTls) options.requireTLS = !smtpConfig.secure;
  if (signal) {
    // Non-pooled Nodemailer.close() does not close an active SMTP connection.
    // Own its underlying socket so abort also stops DATA and TLS upgrades.
    // Nodemailer still performs implicit TLS / STARTTLS and certificate checks.
    options.getSocket = (_options, callback) => {
      const socket = createConnection({ host: smtpConfig.host!, port: smtpConfig.port, signal });
      socket.once("error", callback);
      socket.once("connect", () => {
        socket.removeListener("error", callback);
        callback(null, { connection: socket });
      });
    };
  }
  return nodemailer.createTransport(options);
}

type SmtpFailureReason = "authentication" | "connection" | "tls" | "timeout";

function smtpFailureReason(error: unknown): SmtpFailureReason | undefined {
  const code = error && typeof error === "object" && "code" in error ? error.code : null;
  if (code === "EAUTH") return "authentication";
  if (code === "ETIMEDOUT") return "timeout";
  if (code === "ETLS" || code === "ESOCKET") {
    // Nodemailer associates socket errors with CONN or STARTTLS; TLS error
    // codes may also survive on the original socket error.
    const command = error && typeof error === "object" && "command" in error ? error.command : null;
    if (code === "ETLS" || command === "STARTTLS") return "tls";
  }
  if (code === "ECONNECTION" || code === "ECONNREFUSED" || code === "EDNS" || code === "ESOCKET") {
    return "connection";
  }
}

function isSmtpRejection(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    "responseCode" in error &&
    typeof error.responseCode === "number" &&
    error.responseCode >= 400 &&
    error.responseCode < 600
  );
}

export async function verifySavedSmtp() {
  const { smtp } = await resolveEmailConfig();
  if (!smtp.host || !Number.isInteger(smtp.port) || smtp.port < 1 || smtp.port > 65_535) {
    return "configuration" as const;
  }
  let transport: ReturnType<typeof getSmtpTransport> = null;
  return createTransportContext().run<"verified" | SmtpFailureReason>(
    async (signal) => {
      try {
        transport = getSmtpTransport(smtp, signal, true)!;
        return (await transport.verify()) ? "verified" : "connection";
      } catch (error) {
        return smtpFailureReason(error) ?? "connection";
      } finally {
        transport?.close();
      }
    },
    () => "timeout" as const,
    () => transport?.close()
  );
}

/** Safe to surface through legacy action error handling: never contains provider data. */
export class EmailDeliveryError extends Error {
  constructor(public readonly outcome: AttemptOutcome) {
    super(
      outcome.status === "uncertain"
        ? "Email delivery could not be confirmed. Retrying may send a duplicate."
        : "Email could not be sent. Check the email provider configuration."
    );
    this.name = "EmailDeliveryError";
  }
}

async function send(category: EmailDiagnosticCategory, opts: MailOpts): Promise<AttemptOutcome> {
  const config = await resolveEmailConfig();
  const resolvedTo = opts.to === "FROM" ? config.from : opts.to;
  const mail: WorkerMailOpts = { from: config.from, ...opts, to: resolvedTo };
  const context = createTransportContext();
  let outcome: AttemptOutcome = { status: "failed", reason: "unavailable" };

  if (config.provider === "cloudflare" || config.provider === "cloudflare_api") {
    const worker = config.provider === "cloudflare";
    const url = worker
      ? config.cloudflare.url && config.cloudflare.secret && isSafeWorkerUrl(config.cloudflare.url)
        ? `${config.cloudflare.url}/send`
        : null
      : config.cloudflare.apiToken
        ? cloudflareApiSendUrl(config.cloudflare.accountId)
        : null;
    if (url) {
      const finish = startEmailDiagnostic(category, config.provider);
      let reason: EmailDiagnosticReason | undefined;
      outcome = await context.run(
        async (signal): Promise<AttemptOutcome> => {
          const response = await fetch(url, {
            method: "POST",
            signal,
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${worker ? config.cloudflare.secret : config.cloudflare.apiToken}`,
            },
            body: JSON.stringify(mail),
          });
          if (!response.ok) {
            reason = httpDiagnosticReason(response.status);
            return httpFailure(response.status);
          }
          const ack: unknown = await response.json();
          return ack &&
            typeof ack === "object" &&
            (worker ? "ok" in ack && ack.ok === true : "success" in ack && ack.success === true)
            ? { status: "accepted" }
            : unconfirmed();
        },
        unconfirmed,
        () => {
          reason = "timeout";
        }
      );
      finish([outcome], reason);
    }
    if (outcome.status === "accepted") return outcome;
    // Only a definitive rejection or an unavailable primary permits SMTP fallback.
    if (outcome.status === "uncertain") throw new EmailDeliveryError(outcome);
  }

  if (config.smtp.host) {
    const finish = startEmailDiagnostic(category, "smtp");
    let reason: EmailDiagnosticReason | undefined;
    let transport: ReturnType<typeof getSmtpTransport> = null;
    outcome = await context.run(
      async (signal): Promise<AttemptOutcome> => {
        transport = getSmtpTransport(config.smtp, signal)!;
        try {
          const info = await transport.sendMail(mail);
          const destinations = opts.bcc ?? resolvedTo;
          const expected = Array.isArray(destinations) ? destinations : [destinations];
          const addresses = (values: unknown): string[] =>
            !Array.isArray(values)
              ? []
              : values.flatMap((value) =>
                  typeof value === "string"
                    ? [value.toLowerCase()]
                    : value &&
                        typeof value === "object" &&
                        "address" in value &&
                        typeof value.address === "string"
                      ? [value.address.toLowerCase()]
                      : []
                );
          const accepted = addresses(info.accepted);
          const rejected = addresses(info.rejected);
          if (expected.every((address) => accepted.includes(address.toLowerCase())))
            return { status: "accepted" };
          if (expected.every((address) => rejected.includes(address.toLowerCase())))
            return { status: "failed", reason: "rejected" };
          return unconfirmed();
        } catch (error) {
          reason = smtpFailureReason(error);
          return isSmtpRejection(error) ? { status: "failed", reason: "rejected" } : unconfirmed();
        }
      },
      unconfirmed,
      () => {
        reason = "timeout";
        transport?.close();
      }
    );
    finish([outcome], reason);
    if (outcome.status === "accepted") return outcome;
    throw new EmailDeliveryError(outcome);
  }

  if (config.provider === "console" && process.env.NODE_ENV !== "production") {
    console.log("[email:dev]", { to: resolvedTo, subject: opts.subject, html: opts.html });
    return { status: "skipped", reason: "unavailable" };
  }
  console.warn("[email] No email transport configured or provider rejected the message.");
  throw new EmailDeliveryError(outcome);
}

/**
 * Send an already-rendered email through the configured transport. Used by the
 * admin/host template test-sends, which render via the registry themselves.
 */
export async function sendRenderedEmail(
  opts: {
    to: string;
    subject: string;
    html: string;
    text?: string;
  },
  category: "admin_test" | "host_test" = "host_test"
) {
  return send(category, opts);
}

export async function sendMagicLinkEmail(to: string, magicLink: string, locale: Locale, code = "") {
  if (process.env.NODE_ENV !== "production") {
    console.info(
      `[auth:magic-link-fallback] Magic link for ${to} is: ${magicLink}${code ? `; code: ${code}` : ""}`
    );
  }

  const { subject, body } = await templateCopy("magicLink", {}, locale, !code);
  const { html, text } = await renderEmail(
    createElement(MagicLinkEmail, { theme: appShellEmailTheme(), body, magicLink, code }),
    locale
  );
  return send(code ? "account" : "verification", { to, subject, html, text });
}

export async function sendWelcomeEmail(to: string, magicLink: string, locale: Locale) {
  if (process.env.NODE_ENV !== "production") {
    console.log(`[admin:welcome-email] Welcome link for ${to} is: ${magicLink}`);
  }

  const { subject, body } = await templateCopy("welcome", {}, locale);
  const { html, text } = await renderEmail(
    createElement(WelcomeEmail, { theme: appShellEmailTheme(), body, magicLink }),
    locale
  );
  return send("account", { to, subject, html, text });
}

export async function sendCoHostInviteEmail(
  to: string,
  opts: {
    locale: Locale;
    hostName: string;
    eventTitle: string;
    eventSlug: string;
    startAt: Date;
    locationName?: string | null;
    inviteUrl: string;
    replyTo?: string;
  } & EventEmailContext
) {
  if (!(await isChannelEnabled("email"))) return;
  const event = eventDetails(opts);
  const { subject } = await templateCopy(
    "coHostInvite",
    {
      hostName: opts.hostName,
      eventTitle: opts.eventTitle,
    },
    opts.locale
  );
  const { html, text } = await renderEmail(
    createElement(CoHostInviteEmail, {
      theme: resolveEmailTheme(opts.theme),
      event,
      hostName: opts.hostName,
      inviteUrl: opts.inviteUrl,
    }),
    opts.locale
  );
  return send("invitation", { to, subject, html, text, replyTo: opts.replyTo });
}

export type EventEmailContext = {
  theme?: EmailThemeInput | null;
  eventId?: string;
  endAt?: Date | null;
  timezone?: string;
  locationAddress?: string | null;
  locationType?: "PHYSICAL" | "VIRTUAL" | "TBD";
  virtualUrl?: string | null;
};

function eventDetails(
  opts: {
    eventTitle: string;
    eventSlug: string;
    startAt: Date;
    locationName?: string | null;
  } & EventEmailContext
): EventEmailDetails {
  return {
    id: opts.eventId ?? opts.eventSlug,
    slug: opts.eventSlug,
    title: opts.eventTitle,
    startAt: opts.startAt,
    endAt: opts.endAt ?? null,
    timezone: opts.timezone,
    locationType: opts.locationType,
    locationName: opts.locationName ?? null,
    locationAddress: opts.locationAddress ?? null,
    virtualUrl: opts.virtualUrl ?? null,
  };
}

export async function sendEventInviteEmail(
  to: string,
  opts: {
    locale: Locale;
    guestName: string;
    hostName: string;
    eventTitle: string;
    eventSlug: string;
    startAt: Date;
    locationName?: string | null;
    rsvpBaseUrl: string;
    maybeEnabled: boolean;
    replyTo?: string;
  } & EventEmailContext
) {
  if (!(await isChannelEnabled("email"))) return;
  const eventUrl = new URL(`${APP_URL}/e/${opts.eventSlug}`);
  const token = new URL(opts.rsvpBaseUrl).searchParams.get("token");
  if (token) eventUrl.searchParams.set("token", token);
  const event = eventDetails(opts);
  const { subject, body, toggles } = await templateCopy(
    "invite",
    {
      guestName: opts.guestName,
      hostName: opts.hostName,
      eventTitle: opts.eventTitle,
      eventDate: formatEventDateTime(opts.startAt, opts.endAt, opts.timezone, opts.locale).date,
      location: opts.locationName ?? "",
    },
    opts.locale
  );
  const { html, text } = await renderEmail(
    createElement(InviteEmail, {
      theme: resolveEmailTheme(opts.theme),
      body,
      toggles,
      event,
      hostName: opts.hostName,
      rsvpBaseUrl: opts.rsvpBaseUrl,
      maybeEnabled: opts.maybeEnabled,
      eventUrl: eventUrl.toString(),
    }),
    opts.locale
  );
  return send("invitation", { to, subject, html, text, replyTo: opts.replyTo });
}

export async function sendApprovalEmail(
  to: string,
  opts: {
    locale: Locale;
    guestName: string;
    eventTitle: string;
    eventSlug: string;
    approved: boolean;
    message?: string;
    replyTo?: string;
    theme?: EmailThemeInput | null;
  }
) {
  if (!(await isChannelEnabled("email"))) return;
  return send("event", { to, ...(await renderApprovalMail(opts)) });
}

async function renderApprovalMail(opts: Parameters<typeof sendApprovalEmail>[1]) {
  const eventUrl = `${APP_URL}/e/${opts.eventSlug}`;
  const { subject, toggles } = await templateCopy(
    "approval",
    {
      guestName: opts.guestName,
      eventTitle: opts.eventTitle,
      decision: (await getTranslator(opts.locale))(
        opts.approved ? "Email.decision.approved" : "Email.decision.declined"
      ),
    },
    opts.locale
  );
  const { html, text } = await renderEmail(
    createElement(ApprovalEmail, {
      theme: resolveEmailTheme(opts.theme),
      toggles,
      eventTitle: opts.eventTitle,
      approved: opts.approved,
      hostMessage: opts.message,
      eventUrl,
    }),
    opts.locale
  );
  return { subject, html, text, replyTo: opts.replyTo };
}

type BlastEmailOptions = {
  locale: Locale;
  eventTitle: string;
  eventSlug: string;
  message: string;
  hostName: string;
  replyTo?: string;
  theme?: EmailThemeInput | null;
};

async function renderBlastMail(opts: BlastEmailOptions) {
  const eventUrl = `${APP_URL}/e/${opts.eventSlug}`;
  const { subject, toggles } = await templateCopy(
    "blast",
    {
      hostName: opts.hostName,
      eventTitle: opts.eventTitle,
    },
    opts.locale
  );
  const { html, text } = await renderEmail(
    createElement(BlastEmail, {
      theme: resolveEmailTheme(opts.theme),
      toggles,
      eventTitle: opts.eventTitle,
      hostName: opts.hostName,
      message: opts.message,
      eventUrl,
    }),
    opts.locale
  );
  return { subject, html, text, replyTo: opts.replyTo };
}

export async function sendBlastEmail(to: string[], opts: BlastEmailOptions) {
  if (!(await isChannelEnabled("email"))) return;
  return send("event", { to: "FROM", bcc: to, ...(await renderBlastMail(opts)) });
}

/** Result-bearing path for unified notifications; legacy send contracts stay intact. */
export async function createEmailNotificationAdapter(
  options: { hostAlerts?: boolean } = {}
): Promise<NotificationAdapter> {
  const config = await resolveEmailConfig();
  const workerReady =
    config.provider === "cloudflare" &&
    !!config.cloudflare.secret &&
    !!config.cloudflare.url &&
    isSafeWorkerUrl(config.cloudflare.url);
  const apiUrl =
    config.provider === "cloudflare_api" && config.cloudflare.apiToken
      ? cloudflareApiSendUrl(config.cloudflare.accountId)
      : null;
  const apiReady = apiUrl !== null;
  const smtpReady = !!config.smtp.host;
  const adapter: NotificationAdapter = {
    channel: "email",
    kinds: ["event_update", "confirmation", "approval", "host_alert", "connection_verification"],
    available:
      (options.hostAlerts || (await isChannelEnabled("email"))) &&
      (workerReady || apiReady || smtpReady),
    async deliver(message, targets, context) {
      if (message.kind !== "event_update" && targets.length > 1) {
        return Promise.all(
          targets.map(async (target) => (await adapter.deliver(message, [target], context))[0])
        );
      }
      const outcomes: AttemptOutcome[] = targets.map(() => ({
        status: "skipped",
        reason: "invalid_destination",
      }));
      const valid = targets.flatMap((target, index) => {
        const parsed = AddRsvpSchema.shape.guestEmail.safeParse(target.destination);
        return parsed.success && parsed.data
          ? [{ ...target, destination: parsed.data, index }]
          : [];
      });
      if (!valid.length) return outcomes;
      const category = message.kind === "connection_verification" ? "verification" : "event";
      const mail = await renderNotificationMail(message, valid[0]);
      let pending = valid;
      if (workerReady || apiReady) {
        let finish: ReturnType<typeof startEmailDiagnostic> | undefined;
        let reason: EmailDiagnosticReason | undefined;
        const results = await context.run(
          async (signal): Promise<AttemptOutcome[]> => {
            const authorized = await Promise.all(
              valid.map(async (target) => !target.authorize || (await target.authorize()))
            );
            const active = valid.filter((_, index) => authorized[index]);
            if (!active.length)
              return valid.map(() => ({ status: "skipped", reason: "unavailable" }));
            if (signal.aborted) return valid.map(unconfirmed);
            const payload = {
              from: config.from,
              to: config.from,
              bcc: active.map((target) => target.destination),
              ...mail,
            };
            const url = workerReady ? `${config.cloudflare.url}/send` : apiUrl!;
            finish = startEmailDiagnostic(category, workerReady ? "cloudflare" : "cloudflare_api");
            const response = await fetch(url, {
              method: "POST",
              signal,
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${workerReady ? config.cloudflare.secret : config.cloudflare.apiToken}`,
              },
              body: JSON.stringify(payload),
            });
            if (!response.ok) {
              reason = httpDiagnosticReason(response.status);
              return valid.map((_, index) =>
                authorized[index]
                  ? httpFailure(response.status)
                  : { status: "skipped", reason: "unavailable" }
              );
            }
            const ack: unknown = await response.json();
            const confirmed =
              ack &&
              typeof ack === "object" &&
              (workerReady
                ? "ok" in ack && ack.ok === true
                : "success" in ack && ack.success === true);
            return valid.map((_, index) =>
              !authorized[index]
                ? { status: "skipped", reason: "unavailable" }
                : confirmed
                  ? { status: "accepted" }
                  : unconfirmed()
            );
          },
          () => valid.map(unconfirmed),
          () => {
            reason = "timeout";
          }
        );
        finish?.(results, reason);
        valid.forEach((target, index) => {
          outcomes[target.index] = results[index];
        });
        // Never repeat a possibly accepted HTTP send through SMTP or another channel.
        pending = smtpReady ? valid.filter((_, index) => results[index].status === "failed") : [];
      }
      if (pending.length && smtpReady) {
        let finish: ReturnType<typeof startEmailDiagnostic> | undefined;
        let reason: EmailDiagnosticReason | undefined;
        let transport: ReturnType<typeof getSmtpTransport> = null;
        const results = await context.run(
          async (signal) => {
            const authorized = await Promise.all(
              pending.map(async (target) => !target.authorize || (await target.authorize()))
            );
            const active = pending.filter((_, index) => authorized[index]);
            if (!active.length)
              return pending.map(() => ({
                status: "skipped" as const,
                reason: "unavailable" as const,
              }));
            if (signal.aborted) return pending.map(unconfirmed);
            transport = getSmtpTransport(config.smtp, signal)!;
            finish = startEmailDiagnostic(category, "smtp");
            try {
              const info: unknown = await transport.sendMail({
                from: config.from,
                to: config.from,
                bcc: active.map((target) => target.destination),
                ...mail,
              });
              const accepted =
                info &&
                typeof info === "object" &&
                "accepted" in info &&
                Array.isArray(info.accepted)
                  ? info.accepted
                  : [];
              const rejected =
                info &&
                typeof info === "object" &&
                "rejected" in info &&
                Array.isArray(info.rejected)
                  ? info.rejected
                  : [];
              const contains = (values: unknown[], address: string) =>
                values.some(
                  (value) =>
                    typeof value === "string" && value.toLowerCase() === address.toLowerCase()
                );
              return pending.map((target, index) =>
                !authorized[index]
                  ? { status: "skipped" as const, reason: "unavailable" as const }
                  : contains(accepted, target.destination)
                    ? { status: "accepted" as const }
                    : contains(rejected, target.destination)
                      ? { status: "failed" as const, reason: "rejected" as const }
                      : unconfirmed()
              );
            } catch (error) {
              reason = smtpFailureReason(error);
              const rejected = isSmtpRejection(error);
              return pending.map((_, index) =>
                !authorized[index]
                  ? { status: "skipped" as const, reason: "unavailable" as const }
                  : rejected
                    ? { status: "failed" as const, reason: "rejected" as const }
                    : unconfirmed()
              );
            }
          },
          () => pending.map(unconfirmed),
          () => {
            reason = "timeout";
            transport?.close();
          }
        );
        finish?.(results, reason);
        pending.forEach((target, index) => {
          outcomes[target.index] = results[index];
        });
      }
      return outcomes;
    },
  };
  return adapter;
}

export async function sendRsvpConfirmationEmail(
  to: string,
  opts: {
    locale: Locale;
    guestName: string;
    eventTitle: string;
    eventSlug: string;
    status: "GOING" | "MAYBE" | "NO";
    editToken: string;
    startAt: Date;
    locationName?: string | null;
    replyTo?: string;
  } & EventEmailContext
) {
  if (!(await isChannelEnabled("email"))) return;
  return send("event", { to, ...(await renderConfirmationMail(opts)) });
}

async function renderConfirmationMail(opts: Parameters<typeof sendRsvpConfirmationEmail>[1]) {
  const eventUrl = `${APP_URL}/e/${opts.eventSlug}`;
  const editUrl = `${APP_URL}/e/${opts.eventSlug}/rsvp?token=${opts.editToken}`;
  const t = await getTranslator(opts.locale);
  const label = t(`Email.status.${opts.status}`);
  const event = eventDetails(opts);
  const { subject, body, toggles } = await templateCopy(
    "rsvpConfirmation",
    {
      guestName: opts.guestName,
      eventTitle: opts.eventTitle,
      eventDate: formatEventDateTime(opts.startAt, opts.endAt, opts.timezone, opts.locale).date,
      location: opts.locationName ?? "",
      status: label,
    },
    opts.locale
  );
  const { html, text } = await renderEmail(
    createElement(RsvpConfirmationEmail, {
      theme: resolveEmailTheme(opts.theme),
      body,
      toggles,
      event,
      status: opts.status,
      eventUrl,
      editUrl,
      manageUrl: `${APP_URL}/e/${opts.eventSlug}/notifications?token=${opts.editToken}`,
    }),
    opts.locale
  );
  return { subject, html, text, replyTo: opts.replyTo };
}

export async function sendHostRsvpAlertEmail(
  to: string,
  opts: {
    locale: Locale;
    guestName: string;
    status: "GOING" | "MAYBE" | "NO";
    plusOneCount: number;
    note?: string | null;
    eventTitle: string;
    eventSlug: string;
    goingCount: number;
    maybeCount: number;
    noCount: number;
    theme?: EmailThemeInput | null;
  }
) {
  return send("event", { to, ...(await renderHostAlertMail(opts)) });
}

async function renderHostAlertMail(opts: Parameters<typeof sendHostRsvpAlertEmail>[1]) {
  const guestListUrl = `${APP_URL}/e/${opts.eventSlug}#guests`;
  const t = await getTranslator(opts.locale);
  const label = t(`Email.status.${opts.status}`);
  const { subject } = await templateCopy(
    "hostRsvpAlert",
    {
      guestName: opts.guestName,
      status: label,
      eventTitle: opts.eventTitle,
    },
    opts.locale
  );
  const { html, text } = await renderEmail(
    createElement(HostRsvpAlertEmail, {
      theme: resolveEmailTheme(opts.theme),
      guestName: opts.guestName,
      status: opts.status,
      plusOneCount: opts.plusOneCount,
      note: opts.note,
      eventTitle: opts.eventTitle,
      goingCount: opts.goingCount,
      maybeCount: opts.maybeCount,
      noCount: opts.noCount,
      guestListUrl,
    }),
    opts.locale
  );
  return { subject, html, text };
}

export async function testEmailConfig(
  testTo: string,
  config: {
    provider: string;
    from: string;
    smtp: {
      host?: string;
      port: number;
      secure: boolean;
      user?: string;
      pass?: string;
    };
    cloudflare: {
      url?: string;
      secret?: string;
      accountId?: string;
      apiToken?: string;
    };
  },
  locale: Locale = DEFAULT_LOCALE
): Promise<{ success: boolean; error?: string }> {
  const { subject, body } = await templateCopy("test", {}, locale);
  const { html, text } = await renderEmail(
    createElement(TestEmail, { theme: appShellEmailTheme(), body }),
    locale
  );

  const payload = { from: config.from, to: testTo, subject, html, text };

  async function testHttp(
    provider: "cloudflare" | "cloudflare_api",
    url: string,
    secret: string,
    rejectedMessage: string,
    connectionMessage: string
  ) {
    const finish = startEmailDiagnostic("admin_test", provider);
    let reason: EmailDiagnosticReason | undefined;
    const outcome = await createTransportContext().run<AttemptOutcome>(
      async (signal) => {
        const response = await fetch(url, {
          method: "POST",
          signal,
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${secret}`,
          },
          body: JSON.stringify(payload),
        }).catch(() => {
          if (!signal.aborted) reason = "connection";
          return null;
        });
        if (!response) return unconfirmed();
        if (!response.ok) {
          reason = httpDiagnosticReason(response.status);
          return httpFailure(response.status);
        }
        const ack: unknown = await response.json();
        return ack &&
          typeof ack === "object" &&
          (provider === "cloudflare"
            ? "ok" in ack && ack.ok === true
            : "success" in ack && ack.success === true)
          ? { status: "accepted" }
          : unconfirmed();
      },
      unconfirmed,
      () => {
        reason = "timeout";
      }
    );
    finish([outcome], reason);
    if (outcome.status === "accepted") return { success: true };
    return {
      success: false,
      error: reason === "connection" || reason === "timeout" ? connectionMessage : rejectedMessage,
    };
  }

  if (config.provider === "cloudflare_api") {
    if (!config.cloudflare.accountId || !config.cloudflare.apiToken) {
      return { success: false, error: "Cloudflare Account ID and API Token are required." };
    }
    const url = cloudflareApiSendUrl(config.cloudflare.accountId);
    if (!url) {
      return {
        success: false,
        error:
          "Invalid Cloudflare Account ID. Use the 32-character hexadecimal ID from your Cloudflare dashboard.",
      };
    }
    return testHttp(
      "cloudflare_api",
      url,
      config.cloudflare.apiToken,
      "Cloudflare REST API request failed. Verify your Account ID, API Token, and sender configuration.",
      "Failed to connect to Cloudflare REST API. Check your network connection and API endpoint."
    );
  }

  if (config.provider === "cloudflare") {
    if (!config.cloudflare.url || !isSafeWorkerUrl(config.cloudflare.url)) {
      return {
        success: false,
        error: "Invalid or unsafe Cloudflare Worker URL. Only public HTTPS URLs are allowed.",
      };
    }
    return testHttp(
      "cloudflare",
      `${config.cloudflare.url}/send`,
      config.cloudflare.secret ?? "",
      "Cloudflare Worker request failed. Verify your Worker URL and Secret.",
      "Failed to connect to Cloudflare Worker. Check your network connection and Worker URL."
    );
  }

  if (config.provider === "smtp") {
    if (!config.smtp.host) {
      return { success: false, error: "SMTP Host is not configured." };
    }
    const finish = startEmailDiagnostic("admin_test", "smtp");
    let sending = false;
    try {
      const transport = nodemailer.createTransport({
        host: config.smtp.host,
        port: config.smtp.port,
        secure: config.smtp.secure,
        auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
      });
      await transport.verify();
      sending = true;
      await transport.sendMail(payload);
      finish([{ status: "accepted" }]);
      return { success: true };
    } catch (error) {
      const reason = smtpFailureReason(error) ?? (sending ? undefined : "connection");
      const rejected = !sending || reason === "authentication" || isSmtpRejection(error);
      finish([rejected ? { status: "failed" } : unconfirmed()], reason);
      return {
        success: false,
        error: "SMTP connection failed. Check your host, port, credentials, and network settings.",
      };
    }
  }

  // console provider fallback
  console.log("[email:dev-test]", { to: testTo, subject });
  return { success: true };
}

async function renderNotificationMail(message: NotificationMessage, target: DeliveryTarget) {
  if (message.kind === "confirmation")
    return renderConfirmationMail({ ...message.options, locale: target.locale });
  if (message.kind === "approval")
    return renderApprovalMail({ ...message.options, locale: target.locale });
  if (message.kind === "host_alert")
    return renderHostAlertMail({ ...message.options, locale: target.locale });
  const t = await getTranslator(target.locale);
  if (message.kind === "connection_verification") {
    const { NotificationVerificationEmail } =
      await import("@/emails/templates/NotificationVerificationEmail");
    return {
      subject: t(
        message.purpose === "rsvp"
          ? "Notifications.rsvpVerificationSubject"
          : "Notifications.verificationSubject"
      ),
      ...(await renderEmail(
        createElement(NotificationVerificationEmail, {
          code: message.code,
          purpose: message.purpose,
        }),
        target.locale
      )),
    };
  }
  return renderBlastMail({
    locale: target.locale,
    eventTitle: message.eventTitle,
    eventSlug: message.eventSlug,
    message: message.body,
    hostName: message.hostName ?? t("Email.yourHost"),
    replyTo: message.replyTo,
    theme: message.theme,
  });
}
