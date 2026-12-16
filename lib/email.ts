import { gatewayConfig, sendGateway } from "./apprise/gateways";
import { logger } from "./logger";
import { EmailDeliveryError } from "./delivery-error";
import { DEFAULT_LOCALE, type Locale } from "@/i18n/config";
import { getTranslator } from "@/i18n/server";
import { createElement } from "react";
import nodemailer, { type SMTPTransportOptions } from "nodemailer";
import { createConnection } from "node:net";
import {
  startEmailDiagnostic,
  type EmailDiagnostic,
  type EmailDiagnosticCategory,
  type EmailDiagnosticReason,
} from "./delivery-diagnostics";
import { cloudflareApiSendUrl, emailConfig, configuredCloudflare } from "./delivery-config";
import { getFreshSystemConfigMap, isChannelEnabled, getSystemConfigMap } from "./config";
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
import { getChannelDescriptor } from "./notifications/channels";
import { createTransportContext, httpFailure, unconfirmed } from "./notifications/transport";
import type {
  AttemptOutcome,
  NotificationAdapter,
  NotificationMessage,
  DeliveryTarget,
  TransportContext,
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

export { cloudflareApiSendUrl } from "./delivery-config";

function requestCloudflareApiEmail(
  accountId: string | undefined,
  token: string,
  payload: unknown,
  signal: AbortSignal
) {
  const url = cloudflareApiSendUrl(accountId);
  if (!url) return Promise.resolve(null);
  return fetch(url, {
    method: "POST",
    signal,
    redirect: "error",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
}

type MailOpts = {
  to: string | string[];
  bcc?: string | string[];
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
};

type OutboundMailPayload = {
  from: string;
  to: string | string[];
  bcc?: string | string[];
  replyTo?: string;
  subject: string;
  html: string;
  text?: string;
};

async function resolveEmailConfig() {
  return emailConfig(await getSystemConfigMap());
}

type SmtpConfig = Awaited<ReturnType<typeof resolveEmailConfig>>["smtp"];
type CloudflareRequest = (signal: AbortSignal) => Promise<Response | null>;
type CloudflareSender = {
  provider: "cloudflare_api";
  send: (mail: OutboundMailPayload, signal: AbortSignal) => ReturnType<CloudflareRequest>;
};

function configuredCloudflareSender(
  config: Awaited<ReturnType<typeof resolveEmailConfig>>
): CloudflareSender | null {
  const selected = configuredCloudflare(config);
  if (!selected) return null;
  return {
    provider: selected.provider,
    send: (mail, signal) =>
      requestCloudflareApiEmail(selected.accountId, selected.apiToken, mail, signal),
  };
}

function httpDiagnosticReason(status: number): EmailDiagnosticReason | undefined {
  if (status === 401 || status === 403) return "authentication";
  if (status === 408 || status === 504) return "timeout";
}

/** Whether a Cloudflare response body confirms the provider accepted the message. */
function cloudflareAccepted(ack: unknown): boolean {
  if (!ack || typeof ack !== "object") return false;
  return "success" in ack && ack.success === true;
}

/** What a provider attempt tells its email diagnostic row. */
type DiagnosticAttempt = {
  /** The provider is about to be contacted: time and record this attempt. */
  start(): void;
  /** The safe reason to record with a failed or uncertain outcome. */
  fail(reason: EmailDiagnosticReason | undefined): void;
};

/**
 * Runs one provider attempt within the transport context's time limit and
 * records its diagnostic row (`timeout` when the limit cut it off). Only an
 * attempt that called `start()` is recorded, and not when it ended `unavailable`
 * because no request could be made. `cancel` also runs when the limit is hit.
 * Cancelling makes the operation fail late; that failure must not replace the
 * `timeout` reason (#973).
 */
async function runDiagnosed<T extends AttemptOutcome | AttemptOutcome[]>(
  context: TransportContext,
  category: EmailDiagnosticCategory,
  provider: EmailDiagnostic["provider"],
  operation: (signal: AbortSignal, attempt: DiagnosticAttempt) => Promise<T>,
  uncertain: () => T,
  cancel?: () => void
): Promise<{ outcome: T; reason?: EmailDiagnosticReason }> {
  let finish: ReturnType<typeof startEmailDiagnostic> | undefined;
  let reason: EmailDiagnosticReason | undefined;
  let timedOut = false;
  const attempt: DiagnosticAttempt = {
    start: () => {
      finish ??= startEmailDiagnostic(category, provider);
    },
    fail: (failure) => {
      if (!timedOut) reason = failure;
    },
  };
  const outcome = await context.run(
    (signal) => operation(signal, attempt),
    uncertain,
    () => {
      timedOut = true;
      reason = "timeout";
      cancel?.();
    }
  );
  const results: AttemptOutcome[] = Array.isArray(outcome) ? outcome : [outcome];
  if (!results.every((result) => result.reason === "unavailable")) finish?.(results, reason);
  return { outcome, reason };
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

export { EmailDeliveryError } from "./delivery-error";
async function send(category: EmailDiagnosticCategory, opts: MailOpts): Promise<AttemptOutcome> {
  const config = await resolveEmailConfig();
  const resolvedTo = opts.to === "FROM" ? config.from : opts.to;
  const mail: OutboundMailPayload = { from: config.from, ...opts, to: resolvedTo };
  const context = createTransportContext();
  let outcome: AttemptOutcome = { status: "failed", reason: "unavailable" };

  const throwUnavailable = () => {
    if (
      (category === "admin_test" || category === "host_test") &&
      outcome.reason === "unavailable"
    ) {
      logger.warn("email.test_unavailable");
    }
    throw new EmailDeliveryError(outcome);
  };

  if (
    config.provider === "retired" ||
    config.provider === "invalid" ||
    config.provider === "none"
  ) {
    if (config.provider === "retired") {
      logger.warn("email.retired_transport_blocked");
    }
    throwUnavailable();
  }
  if (config.provider === "console") {
    if (process.env.NODE_ENV !== "production") {
      console.log("[email:dev]", { to: resolvedTo, subject: opts.subject, html: opts.html });
      return { status: "skipped", reason: "unavailable" };
    }
    throwUnavailable();
  }

  if (config.provider === "apprise") {
    const recipients = opts.bcc ?? resolvedTo;
    const addresses = Array.isArray(recipients) ? recipients : [recipients];
    if (!addresses.length) throw new EmailDeliveryError(outcome);
    const results = await Promise.all(
      addresses.map((to) =>
        sendGateway({
          channel: "email",
          to,
          body: mail.html,
          mail,
          category,
          context,
          requireEnabled: category === "invitation",
        })
      )
    );
    if (results.every((r) => r.status === "accepted")) return { status: "accepted" };
    if (results.some((r) => r.status === "accepted" || r.status === "uncertain"))
      throw new EmailDeliveryError(unconfirmed());
    if (!results.every((r) => r.status === "failed" && r.reason === "rejected"))
      throw new EmailDeliveryError(outcome);
    outcome = { status: "failed", reason: "rejected" };
  }
  const cloudflare = configuredCloudflareSender(config);
  if (config.provider === "cloudflare_api" && !cloudflare) {
    throw new EmailDeliveryError(outcome);
  }
  if (cloudflare) {
    ({ outcome } = await runDiagnosed(
      context,
      category,
      cloudflare.provider,
      async (signal, attempt): Promise<AttemptOutcome> => {
        attempt.start();
        const response = await cloudflare.send(mail, signal);
        if (!response) return { status: "failed", reason: "unavailable" };
        if (!response.ok) {
          attempt.fail(httpDiagnosticReason(response.status));
          return httpFailure(response.status);
        }
        return cloudflareAccepted(await response.json()) ? { status: "accepted" } : unconfirmed();
      },
      unconfirmed
    ));
    if (outcome.status === "accepted") return outcome;
    // Only a definitive rejection or an unavailable primary permits SMTP fallback.
    if (outcome.status === "uncertain") throw new EmailDeliveryError(outcome);
  }

  if (config.smtp.host) {
    let transport: ReturnType<typeof getSmtpTransport> = null;
    ({ outcome } = await runDiagnosed(
      context,
      category,
      "smtp",
      async (signal, attempt): Promise<AttemptOutcome> => {
        if (
          config.provider === "apprise" &&
          category === "invitation" &&
          (await getFreshSystemConfigMap()).email_enabled === "false"
        )
          return { status: "skipped", reason: "unavailable" };
        attempt.start();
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
          attempt.fail(smtpFailureReason(error));
          return isSmtpRejection(error) ? { status: "failed", reason: "rejected" } : unconfirmed();
        }
      },
      unconfirmed,
      () => transport?.close()
    ));
    if (outcome.status === "accepted") return outcome;
    throw new EmailDeliveryError(outcome);
  }

  if (config.provider === "console" && process.env.NODE_ENV !== "production") {
    console.log("[email:dev]", { to: resolvedTo, subject: opts.subject, html: opts.html });
    return { status: "skipped", reason: "unavailable" };
  }
  // Sign-in and welcome actions own their diagnostics. Template tests
  // propagate the failure and have no delivery handler of their own.
  if ((category === "admin_test" || category === "host_test") && outcome.reason === "unavailable") {
    logger.warn("email.test_unavailable");
  }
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
  category: "account" | "admin_test" | "host_test" = "host_test"
) {
  return send(category, opts);
}

export async function sendMagicLinkEmail(to: string, magicLink: string, locale: Locale, code = "") {
  const { subject, body } = await templateCopy("magicLink", {}, locale, !code);
  const { html, text } = await renderEmail(
    createElement(MagicLinkEmail, { theme: appShellEmailTheme(), body, magicLink, code }),
    locale
  );
  return send(code ? "account" : "verification", { to, subject, html, text });
}

export async function sendWelcomeEmail(to: string, magicLink: string, locale: Locale) {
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
  const cloudflare = configuredCloudflareSender(config);
  const smtpReady = !!config.smtp.host;
  const appriseReady =
    config.provider === "apprise" && !!(await gatewayConfig("email", await getSystemConfigMap()));
  const canAttemptProvider =
    config.provider === "apprise"
      ? appriseReady
      : config.provider === "cloudflare_api"
        ? cloudflare !== null
        : config.provider === "smtp"
          ? smtpReady
          : false;
  if (config.provider === "retired") {
    logger.warn("email.retired_transport_blocked");
  }
  const adapter: NotificationAdapter = {
    channel: "email",
    kinds: getChannelDescriptor("email").adapterKinds,
    available: (options.hostAlerts || (await isChannelEnabled("email"))) && canAttemptProvider,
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
      if (!canAttemptProvider) {
        for (const target of valid) {
          outcomes[target.index] = { status: "failed", reason: "unavailable" };
        }
        return outcomes;
      }
      const category = message.kind === "connection_verification" ? "verification" : "event";
      const mail = await renderNotificationMail(message, valid[0]);
      let pending = valid;
      if (config.provider === "apprise") {
        await Promise.all(
          valid.map(async (target) => {
            outcomes[target.index] = await sendGateway({
              channel: "email",
              to: target.destination,
              mail: { ...mail, from: config.from },
              body: mail.html,
              category,
              context,
              authorize: target.authorize,
              requireEnabled: !options.hostAlerts,
            });
          })
        );
        pending = valid.filter(
          (t) => outcomes[t.index].status === "failed" && outcomes[t.index].reason === "rejected"
        );
      }
      if (cloudflare) {
        const { outcome: results } = await runDiagnosed(
          context,
          category,
          cloudflare.provider,
          async (signal, attempt): Promise<AttemptOutcome[]> => {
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
            attempt.start();
            const response = await cloudflare.send(payload, signal);
            if (!response) {
              return valid.map((_, index) => ({
                status: authorized[index] ? "failed" : "skipped",
                reason: "unavailable",
              }));
            }
            if (!response.ok) {
              attempt.fail(httpDiagnosticReason(response.status));
              return valid.map((_, index) =>
                authorized[index]
                  ? httpFailure(response.status)
                  : { status: "skipped", reason: "unavailable" }
              );
            }
            const confirmed = cloudflareAccepted(await response.json());
            return valid.map((_, index) =>
              !authorized[index]
                ? { status: "skipped", reason: "unavailable" }
                : confirmed
                  ? { status: "accepted" }
                  : unconfirmed()
            );
          },
          () => valid.map(unconfirmed)
        );
        valid.forEach((target, index) => {
          outcomes[target.index] = results[index];
        });
        // Never repeat a possibly accepted HTTP send through SMTP or another channel.
        pending = smtpReady ? valid.filter((_, index) => results[index].status === "failed") : [];
      }
      if (pending.length && smtpReady) {
        let transport: ReturnType<typeof getSmtpTransport> = null;
        const { outcome: results } = await runDiagnosed(
          context,
          category,
          "smtp",
          async (signal, attempt): Promise<AttemptOutcome[]> => {
            if (
              config.provider === "apprise" &&
              !options.hostAlerts &&
              (await getFreshSystemConfigMap()).email_enabled === "false"
            )
              return pending.map(() => ({ status: "skipped", reason: "unavailable" }) as const);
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
            attempt.start();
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
              attempt.fail(smtpFailureReason(error));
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
          () => transport?.close()
        );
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
      accountId?: string;
      apiToken?: string;
    };
    configMap?: Record<string, string>;
  },
  locale: Locale = DEFAULT_LOCALE
): Promise<{ success: boolean; error?: string }> {
  if (
    !["smtp", "cloudflare_api", "apprise"].includes(config.provider) &&
    (process.env.NODE_ENV === "production" || config.provider !== "console")
  ) {
    logger.warn("email.test_unavailable");
    return {
      success: false,
      error: (await getTranslator(locale))("Ui.Admin.emailProviderRequired"),
    };
  }
  const { subject, body } = await templateCopy("test", {}, locale);
  const { html, text } = await renderEmail(
    createElement(TestEmail, { theme: appShellEmailTheme(), body }),
    locale
  );

  const payload = { from: config.from, to: testTo, subject, html, text };

  if (config.provider === "apprise") {
    const result = await sendGateway({
      channel: "email",
      to: testTo,
      mail: payload,
      body: html,
      category: "admin_test",
      context: createTransportContext(),
      configMap: config.configMap,
    });
    return { success: result.status === "accepted" };
  }
  /** `unavailable`: why no request could be made, when that can happen after validation. */
  async function testHttp(
    provider: CloudflareSender["provider"],
    sendRequest: CloudflareRequest,
    messages: { rejected: string; connection: string; unavailable?: string }
  ) {
    const { outcome, reason } = await runDiagnosed(
      createTransportContext(),
      "admin_test",
      provider,
      async (signal, attempt): Promise<AttemptOutcome> => {
        attempt.start();
        let connectionFailed = false;
        const response = await sendRequest(signal).catch(() => {
          connectionFailed = !signal.aborted;
          return null;
        });
        if (connectionFailed) {
          attempt.fail("connection");
          return unconfirmed();
        }
        if (!response) return { status: "failed", reason: "unavailable" };
        if (!response.ok) {
          attempt.fail(httpDiagnosticReason(response.status));
          return httpFailure(response.status);
        }
        return cloudflareAccepted(await response.json()) ? { status: "accepted" } : unconfirmed();
      },
      unconfirmed
    );
    if (outcome.status === "accepted") return { success: true };
    if (outcome.reason === "unavailable" && messages.unavailable) {
      return { success: false, error: messages.unavailable };
    }
    return {
      success: false,
      error:
        reason === "connection" || reason === "timeout" ? messages.connection : messages.rejected,
    };
  }

  if (config.provider === "cloudflare_api") {
    if (!config.cloudflare.accountId || !config.cloudflare.apiToken) {
      return { success: false, error: "Cloudflare Account ID and API Token are required." };
    }
    const { accountId, apiToken } = config.cloudflare;
    if (!cloudflareApiSendUrl(accountId)) {
      return {
        success: false,
        error:
          "Invalid Cloudflare Account ID. Use the 32-character hexadecimal ID from your Cloudflare dashboard.",
      };
    }
    return testHttp(
      "cloudflare_api",
      (signal) => requestCloudflareApiEmail(accountId, apiToken, payload, signal),
      {
        rejected:
          "Cloudflare REST API request failed. Verify your Account ID, API Token, and sender configuration.",
        connection:
          "Failed to connect to Cloudflare REST API. Check your network connection and API endpoint.",
      }
    );
  }

  if (config.provider === "smtp") {
    if (!config.smtp.host) {
      return { success: false, error: "SMTP Host is not configured." };
    }
    // Same time-limited, cancellable transport as every other send (#973).
    let transport: ReturnType<typeof getSmtpTransport> = null;
    const { outcome } = await runDiagnosed(
      createTransportContext(),
      "admin_test",
      "smtp",
      async (signal, attempt): Promise<AttemptOutcome> => {
        attempt.start();
        const { host, port, secure, user, pass } = config.smtp;
        transport = getSmtpTransport({ host, port, secure, user, pass }, signal)!;
        let sending = false;
        try {
          await transport.verify();
          sending = true;
          await transport.sendMail(payload);
          return { status: "accepted" };
        } catch (error) {
          const reason = smtpFailureReason(error) ?? (sending ? undefined : "connection");
          attempt.fail(reason);
          return !sending || reason === "authentication" || isSmtpRejection(error)
            ? { status: "failed", reason: "rejected" }
            : unconfirmed();
        }
      },
      unconfirmed,
      () => transport?.close()
    );
    if (outcome.status === "accepted") return { success: true };
    return {
      success: false,
      error: "SMTP connection failed. Check your host, port, credentials, and network settings.",
    };
  }

  // Only the development console provider reaches this branch.
  if (process.env.NODE_ENV !== "production") {
    console.log("[email:dev-test]", { to: testTo, subject });
  }
  return { success: true };
}

/**
 * Verify delivery using the saved effective surviving email provider only, with
 * SMTP fallback disabled so ambiguous or failed replacements cannot qualify.
 */
export async function sendSavedEffectiveEmailTestNoFallback(
  testTo: string,
  map: Record<string, string>,
  locale: Locale = DEFAULT_LOCALE
): Promise<{ success: boolean; error?: string }> {
  const cfg = emailConfig(map);
  if (cfg.provider !== "smtp" && cfg.provider !== "cloudflare_api" && cfg.provider !== "apprise") {
    return {
      success: false,
      error: (await getTranslator(locale))("Ui.Admin.emailProviderRequired"),
    };
  }
  return testEmailConfig(
    testTo,
    {
      provider: cfg.provider,
      from: cfg.from,
      smtp: cfg.smtp,
      cloudflare: cfg.cloudflare,
      configMap: map,
    },
    locale
  );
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
