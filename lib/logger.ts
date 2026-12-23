import { z } from "zod";
import { isValidRequestId } from "./request-id";
import { CAPTCHA_ACTIONS } from "./captcha-types";
import { codeReferences, isCodeReference } from "./code-references";

type LogLevel = "debug" | "info" | "warn" | "error";

const LOG_LEVELS: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

const CURRENT_LEVEL: LogLevel = (process.env.LOG_LEVEL as LogLevel) || "info";

const KEYS_TO_MASK = new Set([
  "email",
  "phone",
  "token",
  "password",
  "smtppass",
  "cfworkersecret",
  "cfapitoken",
  "appriseapiauth",
  "appriseauth",
  "telegrambottoken",
  "authorization",
  "authheader",
  "url",
  "urls",
  "to",
  "body",
  "bottoken",
  "webhooktoken",
  "destination",
  "topic",
  "device",
  "deviceid",
  "chatid",
  "tokena",
  "tokenb",
  "tokenc",
  "webhookid",
  "appriseemailurl",
  "apprisesmsurl",
  "apprisesignalurl",
  "accesstoken",
  "apitoken",
  "userkey",
  "secret",
  "apikey",
  "webhookurl",
  "refreshtoken",
  "clientsecret",
  "cloudflareapitoken",
  "cloudflareworkerapisecret",
  "twilioauthtoken",
]);

export function maskPII(obj: unknown): unknown {
  if (!obj || typeof obj !== "object") return obj;
  if (Array.isArray(obj)) return obj.map(maskPII);

  const masked = { ...(obj as Record<string, unknown>) };

  for (const key of Object.keys(masked)) {
    const val = masked[key];
    if (KEYS_TO_MASK.has(key.toLowerCase().replace(/[_-]/g, ""))) {
      masked[key] = "••••••••";
    } else if (val && typeof val === "object") {
      masked[key] = maskPII(val);
    }
  }
  return masked;
}

// #986/#999: never serialize a thrown value. Even name, code and stack can be
// controlled by a remote provider. Only recognized scalar diagnostics survive,
// and the positions of real app files (lib/code-references.ts).
const errorKind = z.enum([
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "URIError",
  "AggregateError",
  "AbortError",
  "TimeoutError",
  "EmailDeliveryError",
  "CaptchaVerificationError",
  "ZodError",
  "PrismaClientKnownRequestError",
  "PrismaClientUnknownRequestError",
  "PrismaClientValidationError",
  "PrismaClientInitializationError",
  "PrismaClientRustPanicError",
  "object",
  "string",
  "number",
  "boolean",
  "bigint",
  "function",
  "symbol",
  "undefined",
  "unknown",
]);
const diagnosticCode = z.enum([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EACCES",
  "EPERM",
  "ENOENT",
  "ENOSPC",
  "EROFS",
  "EIO",
  "EMFILE",
  "ENOTDIR",
  "EISDIR",
  "EPIPE",
  // Nodemailer
  "EAUTH",
  "ECONNECTION",
  "EDNS",
  "EENVELOPE",
  "ESOCKET",
  "ETLS",
  "P1000",
  "P1001",
  "P1002",
  "P1003",
  "P1008",
  "P1010",
  "P1011",
  "P1017",
  "P2002",
  "P2003",
  "P2010",
  "P2021",
  "P2022",
  "P2024",
  "P2025",
  "P2028",
  "P2034",
]);
const failure = z.object({
  error: errorKind,
  code: diagnosticCode.optional(),
  frames: z.array(z.string().refine(isCodeReference)).max(5).optional(),
});
export type SafeErrorFields = z.infer<typeof failure>;

function codeOf(value: unknown) {
  if (!value || typeof value !== "object") return;
  const code = "code" in value ? value.code : "errorCode" in value ? value.errorCode : undefined;
  return typeof code === "string" ? diagnosticCode.safeParse(code).data : undefined;
}
export function safeErrorFields(error: unknown): SafeErrorFields {
  try {
    const kind =
      error instanceof Error ? (errorKind.safeParse(error.name).data ?? "Error") : typeof error;
    const code =
      codeOf(error) ??
      (error && typeof error === "object" && "cause" in error ? codeOf(error.cause) : undefined);
    const frames = error instanceof Error ? codeReferences(error) : [];
    return { error: kind, ...(code && { code }), ...(frames.length && { frames }) };
  } catch {
    // Revoked proxies and throwing getters cannot break the caller.
    return { error: "unknown" };
  }
}

// Only the Next.js instrumentation hook supplies this correlation field.
const digest = z.string().regex(/^[0-9]{1,10}$/);
export function requestErrorFields(error: unknown) {
  const fields = safeErrorFields(error);
  try {
    if (error && typeof error === "object" && "digest" in error) {
      const value = digest.safeParse(error.digest).data;
      if (value) return { ...fields, digest: value };
    }
  } catch {
    /* An inaccessible digest is optional. */
  }
  return fields;
}

const context = z.enum([
  "systemAlerts",
  "addComment",
  "addInfoSection",
  "addPollOption",
  "addRSVP:linkPollVotes",
  "addWalkIn",
  "addWalkInExisting",
  "approveRsvp",
  "castVote",
  "checkInRsvp",
  "claimPotluckItem",
  "cleanupRateLimits",
  "createPoll",
  "declineRsvp",
  "deleteDormantRsvps",
  "deletePollOption",
  "deleteRsvpAsHost",
  "destroySession:db-delete",
  "guestRSVP",
  "inviteFriendAsGuest",
  "reminders:expired-session-cleanup",
  "removeInfoSection",
  "saveEventDates",
  "saveEventField",
  "saveEventLocation",
  "sendGuestInvitations",
  "unclaimPotluckItem",
  "undoCheckIn",
  "updateInfoSection",
  "updatePollSettings",
  "updateRsvpAsHost",
  "upload:release",
  "upload:rollback",
]);
const job = z.enum([
  "process_reminders",
  "process_expired_deletions",
  "process_rate_limit_cleanup",
  "prune_delivery_diagnostics",
  "probe_apprise",
  "run_backup",
  "sync_backup",
]);
export type CronJob = z.infer<typeof job>;
const phase = z.enum(["startup", "scheduled"]);
const httpStatus = z.int().min(100).max(599);
const connectionReason = z.enum(["authentication", "connection", "tls", "timeout"]);
const transportFailure = failure.extend({
  httpStatus: httpStatus.optional(),
  outcome: z.enum(["failed", "uncertain"]).optional(),
  reason: z
    .enum(["unavailable", "rejected", "unconfirmed", ...connectionReason.options])
    .optional(),
});
const request = {
  requestId: z.string().refine(isValidRequestId),
  method: z
    .string()
    .pipe(
      z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD", "OTHER"]).catch("OTHER")
    ),
  // Framework patterns only. Never accept an actual path as a fallback.
  route: z
    .string()
    .pipe(
      z
        .enum([
          "/",
          "/admin",
          "/api/account/export",
          "/api/admin/backups/[filename]",
          "/api/effects/search",
          "/api/health",
          "/api/upload",
          "/api/uploads/[filename]",
          "/auth/accept-cohost",
          "/auth/recover",
          "/auth/recover/submit",
          "/auth/register",
          "/auth/sign-in",
          "/auth/sign-out",
          "/auth/verify",
          "/auth/verify-change",
          "/auth/verify-cohost",
          "/dashboard",
          "/dashboard/events/new",
          "/e/[slug]",
          "/e/[slug]/calendar.ics",
          "/e/[slug]/guests",
          "/e/[slug]/guests.csv",
          "/e/[slug]/notifications",
          "/e/[slug]/questionnaire.csv",
          "/e/[slug]/rsvp",
          "/e/[slug]/settings",
          "/help",
          "/profile",
          "/setup",
          "/_not-found",
          "/proxy",
          "/e/[slug]/opengraph-image",
          "/e/[slug]/twitter-image",
          "unknown",
        ])
        .catch("unknown")
    ),
};
const empty = z.object({});
export const captchaProviderReason = z.enum([
  "invalid-input-secret",
  "missing-input-secret",
  "timeout-or-duplicate",
  "internal-error",
  "invalid-input-response",
  "missing-input-response",
  "bad-request",
]);
const events = {
  "http.request": z.object({
    ...request,
    status: httpStatus,
    durationMs: z.number().nonnegative(),
    ...failure.partial().shape,
  }),
  "http.request.error": failure.extend({
    ...request,
    routeType: z.string().pipe(z.enum(["render", "action", "route", "proxy"])),
    digest: digest.optional(),
  }),
  "i18n.locale_fallback": failure.extend({ source: z.enum(["installation", "event", "events"]) }),
  "background.failed": failure.extend({ context }),
  "account.export": z.object({ userId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/) }),
  "apprise.config.invalid_auth": failure,
  "apprise.gateway_failed": failure.extend({
    reason: z
      .enum([
        "administratorLockout",
        "incompleteSmtpAuth",
        "invalidCredentials",
        "invalidGateway",
        "invalidOrigins",
        "invalidServer",
        "missingConfiguration",
        "missingServer",
        "providerUnavailable",
        "reenterCloudflareApiToken",
        "reenterSmtpPassword",
        "saveFailed",
        "settingsChanged",
      ])
      .optional(),
  }),
  "apprise.telegram.invalid_token": failure,
  "notifications.action_failed": failure,
  "notifications.blast_failed": empty,
  "notifications.health_update_failed": empty,
  "notifications.update_failed": empty,
  "notifications.shared_privacy_blocked": z.object({
    violation: z.enum([
      "empty_body",
      "encoded_payload",
      "private_url_or_token",
      "edit_token",
      "one_time_code",
      "magic_link",
      "non_public_event_title",
      "non_public_counts",
      "event_slug",
      "guest_name",
      "guest_note",
      "update_body",
    ]),
  }),
  "profile.email_verification_failed": empty,
  "profile.phone_verification_failed": empty,
  "effects.search_failed": failure,
  "effects.summaries_failed": failure,
  "captcha.failed": failure.partial().extend({
    action: z.enum(CAPTCHA_ACTIONS),
    reason: z.enum([
      "partial_configuration",
      "missing_or_invalid_token",
      "siteverify_unavailable",
      "challenge_rejected",
      "action_mismatch",
      "hostname_mismatch",
      ...captchaProviderReason.options,
    ]),
    httpStatus: httpStatus.optional(),
  }),
  "auth.registration_config_failed": failure,
  "auth.method_failed": failure,
  "auth.passkey_counter": empty,
  "auth.delivery_failed": transportFailure.extend({
    channel: z.enum(["email", "sms", "telegram", "signal", "apprise"]),
  }),
  "auth.setup_email_unavailable": z.object({
    reason: z.enum(["configuration", ...connectionReason.options]),
  }),
  "admin.welcome_failed": transportFailure,
  "admin.backup_delete_failed": failure,
  "sms.config_failed": failure,
  "sms.unconfigured": empty,
  "sms.retired_transport_blocked": empty,
  "email.retired_transport_blocked": empty,
  "email.test_unavailable": empty,
  "config.credential_invalid": empty,
  "admin.recovery.completed": z.object({
    account: z.string().regex(/^[a-f0-9]{64}$/),
    addressChanged: z.boolean(),
    provider: z.enum(["smtp", "cloudflare_api", "apprise"]),
    upgrade: z.boolean(),
    proof: z.enum(["server", "saved"]),
  }),
  "admin.recovery.codes_created": z.object({
    account: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  "admin.recovery.code_used": z.object({
    account: z.string().regex(/^[a-f0-9]{64}$/),
    remaining: z.number().int().nonnegative(),
  }),
  "admin.recovery.notice_failed": failure,
  "admin.recovery.unavailable": z.object({
    reason: z.enum(["ownership", "filesystem", "secret", "startup"]),
  }),
  "db.initializing": empty,
  "backup.started": empty,
  "backup.completed": empty,
  "backup.failed": failure.extend({
    phase: z.enum(["manual", "scheduled"]),
    reason: z.enum(["pg_dump", "terminated", "configuration", "operation"]),
    exitCode: z.int().min(1).max(255).optional(),
  }),
  "backup.cleanup_failed": failure,
  "backup.list_failed": failure,
  "backup.timestamp_failed": failure,
  "backup.rotating": z.object({ keepCount: z.int().positive() }),
  "backup.rotated": empty,
  "backup.rotation_failed": failure,
  "backup.deleted": empty,
  "backup.delete_failed": failure,
  "scheduler.starting": empty,
  "scheduler.stopped": empty,
  "scheduler.start_failed": failure,
  "scheduler.stop_failed": failure,
  "scheduler.job_failed": failure.extend({ job, phase }),
  "scheduler.lock_busy": z.object({ job }),
  "scheduler.release_failed": failure.extend({ job }),
  "scheduler.backup_disabled": empty,
  "scheduler.backup_scheduled": empty,
  "scheduler.backup_invalid": empty,
  "scheduler.deletions": z.object({ count: z.int().nonnegative() }),
  "scheduler.deletion_skipped": z.object({
    upcoming: z.int().nonnegative().optional(),
    reason: z.enum(["not_due", "upcoming_events"]).optional(),
  }),
  "scheduler.deleted": empty,
  "scheduler.cleanup": empty,
  "reminders.preparation_failed": empty,
};
type EventName = keyof typeof events;
type Metadata<E extends EventName> = z.input<(typeof events)[E]>;
type ArgumentsFor<E extends EventName> = keyof (typeof events)[E]["shape"] extends never
  ? []
  : [meta: Metadata<E>];

function writer(level: LogLevel) {
  return <E extends EventName>(message: E, ...args: ArgumentsFor<NoInfer<E>>) => {
    if (LOG_LEVELS[level] < LOG_LEVELS[CURRENT_LEVEL]) return;
    let line: string;
    const timestamp = new Date().toISOString();
    try {
      const schema =
        typeof message === "string" && Object.hasOwn(events, message) ? events[message] : undefined;
      const parsed = schema?.safeParse(args.length ? args[0] : {});
      if (!parsed?.success) throw new Error();
      // Zod strips unknown keys. Only freshly parsed primitives reach the serializer.
      const { requestId, ...meta } = parsed.data as Record<string, unknown>;
      line = JSON.stringify({
        timestamp,
        level,
        message,
        requestId,
        meta: Object.keys(meta).length ? maskPII(meta) : undefined,
      });
    } catch {
      line = JSON.stringify({ timestamp, level, message: "logging.invalid_event" });
    }
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);
  };
}
/**
 * The one unstructured output: plain-text instructions an operator asked for by
 * setting ADMIN_RECOVERY (lib/recovery/operator.ts). It ignores LOG_LEVEL so the
 * line is easy to find in any log viewer. Never use it for anything else.
 */
export function operatorNotice(line: string) {
  console.log(line);
}

export const logger = {
  debug: writer("debug"),
  info: writer("info"),
  warn: writer("warn"),
  error: writer("error"),
};

/** Best-effort rejections remain visible without changing the main result. */
export function logSafe(source: z.infer<typeof context>) {
  return (err: unknown): null => {
    logger.warn("background.failed", { context: source, ...safeErrorFields(err) });
    return null;
  };
}
