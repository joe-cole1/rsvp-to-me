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
  "accesstoken",
  "apitoken",
  "userkey",
  "secret",
  "apikey",
  "webhookurl",
  "refreshtoken",
]);

function maskPII(obj: unknown): unknown {
  if (!obj || typeof obj !== "object") return obj;
  // Arrays (such as stack frames) stay arrays instead of becoming index-keyed objects.
  if (Array.isArray(obj)) return obj.map(maskPII);

  const masked = { ...(obj as Record<string, unknown>) };

  for (const key of Object.keys(masked)) {
    const val = masked[key];
    if (KEYS_TO_MASK.has(key.toLowerCase())) {
      masked[key] = "••••••••";
    } else if (val && typeof val === "object") {
      masked[key] = maskPII(val);
    }
  }
  return masked;
}

function log(level: LogLevel, message: string, meta?: unknown) {
  if (LOG_LEVELS[level] < LOG_LEVELS[CURRENT_LEVEL]) return;

  const logObject: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    level,
    message,
  };

  if (meta !== undefined && meta !== null) {
    // #342: a request ID sits at the top level so every line for one request
    // can be filtered by the same field.
    if (typeof meta === "object" && !Array.isArray(meta) && "requestId" in meta) {
      const { requestId, ...rest } = meta as Record<string, unknown>;
      if (typeof requestId === "string") logObject.requestId = requestId;
      if (Object.keys(rest).length > 0) logObject.meta = maskPII(rest);
    } else {
      logObject.meta = maskPII(meta);
    }
  }

  if (level === "error") {
    console.error(JSON.stringify(logObject));
  } else if (level === "warn") {
    console.warn(JSON.stringify(logObject));
  } else {
    console.log(JSON.stringify(logObject));
  }
}

export const logger = {
  debug: (message: string, meta?: unknown) => log("debug", message, meta),
  info: (message: string, meta?: unknown) => log("info", message, meta),
  warn: (message: string, meta?: unknown) => log("warn", message, meta),
  error: (message: string, meta?: unknown) => log("error", message, meta),
};

/** The parts of a caught error that are safe to write to a log line. */
export interface SafeErrorFields {
  /** The error's class name (`TypeError`), or `typeof` for non-Error values. */
  error: string;
  /** Next.js's digest, which matches the line Next.js prints for the same error. */
  digest?: string;
  /** Up to {@link MAX_ERROR_FRAMES} `at …` stack frames. */
  frames?: string[];
}

const MAX_ERROR_FRAMES = 10;
const STACK_FRAME = /^\s+at /;

/**
 * #981: an error's message, and the first line of its stack that repeats it,
 * can carry personal data (an email address, a phone number, a token), so log
 * lines record only the error's name, its Next.js digest and its stack frames.
 * Every application log site that reports a caught error uses this.
 */
export function safeErrorFields(error: unknown): SafeErrorFields {
  const fields: SafeErrorFields = { error: error instanceof Error ? error.name : typeof error };
  if (typeof error === "object" && error !== null && "digest" in error) {
    const digest = (error as { digest: unknown }).digest;
    if (digest !== undefined && digest !== null) fields.digest = String(digest);
  }
  if (error instanceof Error && typeof error.stack === "string") {
    // Skip the header (`Name: message`, which may span lines) before reading
    // frames, so a message line shaped like a frame is never kept.
    const stack = error.stack;
    const messageAt = error.message ? stack.indexOf(error.message) : -1;
    const rest =
      messageAt >= 0
        ? stack.slice(messageAt + error.message.length)
        : stack.slice(stack.indexOf("\n") + 1 || stack.length);
    const frames = rest
      .split("\n")
      .filter((line) => STACK_FRAME.test(line))
      .slice(0, MAX_ERROR_FRAMES)
      .map((line) => line.trim());
    if (frames.length > 0) fields.frames = frames;
  }
  return fields;
}

/**
 * L-4: shared rejection handler for fire-and-forget promises whose failures
 * must never break the main flow (activity logging, best-effort notification
 * sends). Instead of `.catch(() => {})` discarding the error invisibly, the
 * swallowed error is recorded at warning level without its potentially private message. Resolves to `null` so
 * `await p.catch(logSafe("ctx"))` keeps the same "value or null" semantics
 * as the previous `.catch(() => null)` call sites.
 */
export function logSafe(context: string) {
  return (err: unknown): null => {
    log("warn", `Swallowed non-critical error in ${context}`, safeErrorFields(err));
    return null;
  };
}
