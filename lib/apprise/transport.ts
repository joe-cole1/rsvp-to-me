// Shared by the server-only client and the standalone upgrade wizard.
import { createTransportContext, unconfirmed } from "@/lib/notifications/transport";
import type { AttemptOutcome, TransportContext } from "@/lib/notifications/types";
import type { ResolvedAppriseConfig } from "./config";

export const APPRISE_MAX_NOTIFY_RESPONSE_BYTES = 64 * 1024;
const APPRISE_MAX_DETAILS_RESPONSE_BYTES = 2 * 1024 * 1024;

type AppriseNotifyRequest = {
  urls: string;
  body: string;
  title?: string;
  type?: "info" | "success" | "warning" | "failure";
  format?: "text" | "markdown" | "html";
};

type AppriseHealthCheckResult =
  | { ok: true; status: number }
  | {
      ok: false;
      status?: number;
      error:
        | "unconfigured"
        | "invalid_url"
        | "insecure_url"
        | "invalid_auth"
        | "auth_rejected"
        | "http_error"
        | "invalid_response"
        | "unreachable";
    };

type AppriseDetailsCheckResult =
  | { ok: true; status: number; version?: string; schemaCount?: number; schemes?: string[] }
  | {
      ok: false;
      status?: number;
      error:
        | "unconfigured"
        | "invalid_url"
        | "insecure_url"
        | "invalid_auth"
        | "auth_rejected"
        | "http_error"
        | "invalid_response"
        | "unreachable";
    };

async function readBoundedText(
  response: Response,
  maxBytes: number
): Promise<{ ok: true; text: string } | { ok: false; reason: "too_large" | "stream_error" }> {
  const rawLength = response.headers.get("content-length");
  if (rawLength !== null) {
    const parsedLength = Number(rawLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      await response.body?.cancel().catch(() => {});
      return { ok: false, reason: "too_large" };
    }
  }

  if (!response.body) {
    try {
      const text = await response.text();
      if (Buffer.byteLength(text, "utf8") > maxBytes) {
        return { ok: false, reason: "too_large" };
      }
      return { ok: true, text };
    } catch {
      return { ok: false, reason: "stream_error" };
    }
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => {});
    return { ok: false, reason: "stream_error" };
  }

  return { ok: true, text: Buffer.concat(chunks, total).toString("utf8") };
}

function buildHeaders(
  config: Extract<ResolvedAppriseConfig, { status: "configured" }>,
  extra: Record<string, string>
): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  if (config.authHeader) {
    headers.Authorization = config.authHeader;
  }
  return headers;
}

function isValidSingleNotifyUrl(urls: string): boolean {
  if (!urls || typeof urls !== "string") return false;
  if (/[\s\r\n\0,]/.test(urls)) return false;
  return /^[a-z0-9][a-z0-9+.-]*:\/\//i.test(urls);
}

function isValidAppriseNotifyAck(text: string): boolean {
  if (!text) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return false;
  }
  const record = parsed as Record<string, unknown>;
  return "error" in record && record.error === null && Array.isArray(record.details);
}

/**
 * Probe `GET /status` on the Apprise sidecar with `Accept: application/json`.
 */
export async function checkAppriseStatus(
  config: ResolvedAppriseConfig,
  context?: TransportContext
): Promise<AppriseHealthCheckResult> {
  if (config.status === "unconfigured") {
    return { ok: false, error: "unconfigured" };
  }
  if (config.status === "invalid") {
    return { ok: false, error: config.reason };
  }

  const transport = context ?? createTransportContext();
  return transport.run<AppriseHealthCheckResult>(
    async (signal) => {
      const response = await fetch(`${config.url}/status`, {
        method: "GET",
        redirect: "error",
        signal,
        headers: buildHeaders(config, {
          Accept: "application/json",
        }),
      });

      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel().catch(() => {});
        return { ok: false, status: response.status, error: "auth_rejected" };
      }

      if (response.status < 200 || response.status >= 300) {
        await response.body?.cancel().catch(() => {});
        return { ok: false, status: response.status, error: "http_error" };
      }

      const read = await readBoundedText(response, APPRISE_MAX_NOTIFY_RESPONSE_BYTES);
      if (!read.ok) {
        return { ok: false, status: response.status, error: "invalid_response" };
      }

      const trimmed = read.text.trim();
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const record = parsed as Record<string, unknown>;
          const statusObj = record.status;
          const details =
            statusObj && typeof statusObj === "object" && !Array.isArray(statusObj)
              ? (statusObj as Record<string, unknown>).details
              : null;
          if (
            record.degraded === false &&
            record.stateless_enabled === true &&
            Array.isArray(details) &&
            details.length > 0 &&
            details.every((entry) => entry === "OK")
          ) {
            return { ok: true, status: response.status };
          }
        }
      } catch {
        // Fall through to invalid_response.
      }
      return { ok: false, status: response.status, error: "invalid_response" };
    },
    () => ({ ok: false, error: "unreachable" })
  );
}

function readSchemes(entries: unknown[]): string[] | undefined {
  const schemes = new Set<string>();
  for (const entry of entries) {
    if (
      !entry ||
      typeof entry !== "object" ||
      !("protocols" in entry) ||
      !("secure_protocols" in entry)
    )
      return;
    for (const list of [entry.protocols, entry.secure_protocols]) {
      if (list === null) continue;
      if (!Array.isArray(list)) return;
      for (const scheme of list) {
        if (typeof scheme !== "string" || !/^[a-z0-9_-]+$/i.test(scheme)) return;
        schemes.add(scheme.toLowerCase());
      }
    }
  }
  return [...schemes];
}

/**
 * Probe `GET /details` on the Apprise sidecar with `Accept: application/json`.
 */
export async function checkAppriseDetails(
  config: ResolvedAppriseConfig,
  context?: TransportContext
): Promise<AppriseDetailsCheckResult> {
  if (config.status === "unconfigured") {
    return { ok: false, error: "unconfigured" };
  }
  if (config.status === "invalid") {
    return { ok: false, error: config.reason };
  }

  const transport = context ?? createTransportContext();
  return transport.run<AppriseDetailsCheckResult>(
    async (signal) => {
      const response = await fetch(`${config.url}/details`, {
        method: "GET",
        redirect: "error",
        signal,
        headers: buildHeaders(config, {
          Accept: "application/json",
        }),
      });

      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel().catch(() => {});
        return { ok: false, status: response.status, error: "auth_rejected" };
      }

      if (response.status < 200 || response.status >= 300) {
        await response.body?.cancel().catch(() => {});
        return { ok: false, status: response.status, error: "http_error" };
      }

      const read = await readBoundedText(response, APPRISE_MAX_DETAILS_RESPONSE_BYTES);
      if (!read.ok) {
        return { ok: false, status: response.status, error: "invalid_response" };
      }

      try {
        const parsed = JSON.parse(read.text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return { ok: false, status: response.status, error: "invalid_response" };
        }
        const record = parsed as Record<string, unknown>;
        if (
          typeof record.version !== "string" ||
          record.version.trim().length === 0 ||
          !Array.isArray(record.schemas)
        ) {
          return { ok: false, status: response.status, error: "invalid_response" };
        }
        return {
          ok: true,
          status: response.status,
          version: record.version,
          schemaCount: record.schemas.length,
          schemes: readSchemes(record.schemas),
        };
      } catch {
        return { ok: false, status: response.status, error: "invalid_response" };
      }
    },
    () => ({ ok: false, error: "unreachable" })
  );
}

export type AppriseDetail = "provider_failed" | "throttled" | "malformed_ack" | "timeout";

/**
 * Submit a single-URL notification to Apprise `POST /notify` using an existing
 * `AbortSignal` (for adapters already holding a `TransportContext` slot).
 */
export async function sendAppriseNotificationWithSignal(
  config: ResolvedAppriseConfig,
  request: AppriseNotifyRequest,
  signal: AbortSignal,
  detail?: (reason: AppriseDetail) => void
): Promise<AttemptOutcome> {
  if (config.status === "unconfigured") {
    return { status: "skipped", reason: "unavailable" };
  }
  if (config.status === "invalid") {
    return { status: "failed", reason: "rejected" };
  }
  if (!isValidSingleNotifyUrl(request.urls) || !request.body) {
    return { status: "failed", reason: "rejected" };
  }

  const payload: Record<string, string> = {
    urls: request.urls,
    body: request.body,
  };
  if (request.title) payload.title = request.title;
  if (request.type) payload.type = request.type;
  if (request.format) payload.format = request.format;

  if (detail) signal.addEventListener("abort", () => detail("timeout"), { once: true });
  const response = await fetch(`${config.url}/notify`, {
    method: "POST",
    redirect: "error",
    signal,
    headers: buildHeaders(config, {
      Accept: "application/json",
      "Content-Type": "application/json",
      "X-Apprise-Log-Level": "error",
    }),
    body: JSON.stringify(payload),
  });

  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => {});
    return { status: "failed", reason: "rejected" };
  }

  if (response.status >= 200 && response.status < 300) {
    const read = await readBoundedText(response, APPRISE_MAX_NOTIFY_RESPONSE_BYTES);
    if (read.ok && isValidAppriseNotifyAck(read.text)) return { status: "accepted" };
    if (!signal.aborted) detail?.("malformed_ack");
    return unconfirmed();
  }

  if (response.status === 424) detail?.("provider_failed");
  if (response.status === 429 || response.status === 503) detail?.("throttled");
  await response.body?.cancel().catch(() => {});
  return unconfirmed();
}

/**
 * Submit a single-URL notification to Apprise `POST /notify` and map the result
 * conservatively per ADR 0008.
 */
export async function sendAppriseNotification(
  config: ResolvedAppriseConfig,
  request: AppriseNotifyRequest,
  context?: TransportContext
): Promise<AttemptOutcome> {
  if (config.status === "unconfigured") {
    return { status: "skipped", reason: "unavailable" };
  }
  if (config.status === "invalid") {
    return { status: "failed", reason: "rejected" };
  }
  if (!isValidSingleNotifyUrl(request.urls) || !request.body) {
    return { status: "failed", reason: "rejected" };
  }

  const transport = context ?? createTransportContext();
  return transport.run<AttemptOutcome>(
    (signal) => sendAppriseNotificationWithSignal(config, request, signal),
    unconfirmed
  );
}
