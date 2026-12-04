import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { buildContentSecurityPolicy } from "@/lib/csp";
import { REQUEST_ID_HEADER, resolveRequestId } from "@/lib/request-id";
import { EVENT_SLUG_HEADER, eventSlugFromPathname } from "@/i18n/event-slug-header";

// API routes are not matched: their logging wrapper (lib/request-logging.ts)
// assigns the request ID there, and they keep the next.config fallback CSP.

export function proxy(request: NextRequest) {
  const nonce = randomBytes(16).toString("base64");
  const contentSecurityPolicy = buildContentSecurityPolicy({
    nonce,
    isDev: process.env.NODE_ENV === "development",
  });

  const requestId = resolveRequestId(request.headers);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", contentSecurityPolicy);
  requestHeaders.set(REQUEST_ID_HEADER, requestId);
  // Only the proxy names the event a page is for (its language applies there);
  // never pass through a value the client sent.
  const eventSlug = eventSlugFromPathname(request.nextUrl.pathname);
  if (eventSlug) requestHeaders.set(EVENT_SLUG_HEADER, eventSlug);
  else requestHeaders.delete(EVENT_SLUG_HEADER);

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });
  response.headers.set("Content-Security-Policy", contentSecurityPolicy);
  response.headers.set(REQUEST_ID_HEADER, requestId);

  return response;
}

export const config = {
  matcher: ["/((?!api(?:/|$)|_next(?:/|$)).*)"],
};
