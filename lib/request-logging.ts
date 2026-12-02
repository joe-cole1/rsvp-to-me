import { logger } from "./logger";
import { REQUEST_ID_HEADER, requestIdFrom, resolveRequestId } from "./request-id";

/**
 * #342: request logging. API route handlers are wrapped so each call writes one
 * `http.request` line with its request ID, method, route pattern, status and
 * duration; a handler that throws is answered with an empty 500 carrying the
 * same ID. Pages and server actions get their ID from Proxy and are logged
 * only when they fail (`logRequestError`, called from `onRequestError`):
 * Next.js reports neither their status nor their duration.
 *
 * Lines carry the route pattern (`/api/uploads/[filename]`), never the URL path
 * or query string, which can hold tokens or file names.
 */

interface RequestLoggingOptions {
  /** Log successful responses at debug level (health checks poll constantly). */
  quiet?: boolean;
}

function withRequestIdHeader(response: Response, requestId: string): Response {
  try {
    response.headers.set(REQUEST_ID_HEADER, requestId);
    return response;
  } catch {
    // Responses such as Response.redirect() have immutable headers.
    const copy = new Response(response.body, response);
    copy.headers.set(REQUEST_ID_HEADER, requestId);
    return copy;
  }
}

function elapsedMs(start: number): number {
  return Math.round((performance.now() - start) * 10) / 10;
}

export function withRequestLogging<Req extends Request, Args extends unknown[]>(
  route: string,
  handler: (request: Req, ...args: Args) => Response | Promise<Response>,
  options: RequestLoggingOptions = {}
): (request: Req, ...args: Args) => Promise<Response> {
  return async (request, ...args) => {
    const requestId = resolveRequestId(request.headers);
    const start = performance.now();
    const base = { requestId, method: request.method, route };

    let response: Response;
    try {
      response = await handler(request, ...args);
    } catch (error) {
      // Answer here instead of rethrowing: a rethrown error reaches Next.js's
      // own 500 (no request ID header) and onRequestError, which can't see this
      // ID and would log the failure under a different one.
      logger.error("http.request", {
        ...base,
        status: 500,
        durationMs: elapsedMs(start),
        error: error instanceof Error ? error.name : typeof error,
      });
      // Keep the stack trace Next.js would have printed, tagged with the ID.
      console.error(`[${requestId}]`, error);
      return new Response(null, {
        status: 500,
        headers: { [REQUEST_ID_HEADER]: requestId, "Cache-Control": "private, no-store" },
      });
    }

    const status = response.status;
    const entry = { ...base, status, durationMs: elapsedMs(start) };
    if (status >= 500) logger.error("http.request", entry);
    else if (options.quiet && status < 400) logger.debug("http.request", entry);
    else logger.info("http.request", entry);

    return withRequestIdHeader(response, requestId);
  };
}

type HeaderBag = Record<string, string | string[] | undefined>;

function firstHeader(headers: HeaderBag, name: string): string | null {
  const value = headers[name];
  return (Array.isArray(value) ? value[0] : value) ?? null;
}

/**
 * Server errors from pages, server actions, route handlers and Proxy. The error
 * message is left out because it can carry personal data; the digest matches
 * the line Next.js prints for the same error.
 */
export function logRequestError(
  error: unknown,
  request: { method: string; headers: HeaderBag },
  context: { routePath: string; routeType: string }
): void {
  const digest =
    typeof error === "object" && error !== null && "digest" in error
      ? String((error as { digest: unknown }).digest)
      : undefined;

  logger.error("http.request.error", {
    requestId: requestIdFrom(firstHeader(request.headers, REQUEST_ID_HEADER)),
    method: request.method,
    route: context.routePath,
    routeType: context.routeType,
    error: error instanceof Error ? error.name : typeof error,
    ...(digest ? { digest } : {}),
  });
}
