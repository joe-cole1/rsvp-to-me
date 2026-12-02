/**
 * #342: one ID per HTTP request, shared by Proxy (pages and server actions) and
 * the API route logging wrapper. A reverse proxy's `x-request-id` is kept when it
 * is a plain token, so operators can follow one request across both logs; any
 * other value is replaced. The ID only correlates log lines and grants nothing.
 */
export const REQUEST_ID_HEADER = "x-request-id";

// Letters, digits and . _ : - only: no spaces or control characters, so a
// caller-chosen ID can't break a log line or a response header.
const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;

export function isValidRequestId(value: string | null | undefined): value is string {
  return typeof value === "string" && REQUEST_ID_PATTERN.test(value);
}

/** Keep a valid inbound ID, otherwise make a new one. */
export function requestIdFrom(inbound: string | null | undefined): string {
  return isValidRequestId(inbound) ? inbound : globalThis.crypto.randomUUID();
}

export function resolveRequestId(headers: Headers): string {
  return requestIdFrom(headers.get(REQUEST_ID_HEADER));
}
