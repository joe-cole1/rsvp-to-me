/**
 * The proxy names the event a page request is for, so server code anywhere in
 * the request (pages, server actions, metadata, images) can use the event's
 * language without threading it through every call. Only the proxy sets it:
 * it replaces any value a client sends. API routes are not proxied and never
 * read it.
 */
export const EVENT_SLUG_HEADER = "x-event-slug";

// Encoded path segments longer than this are never real event slugs.
const MAX_ENCODED_SLUG_LENGTH = 256;
const EVENT_PATH = /^\/e\/([^/]+)(?:\/|$)/;

/** The still-encoded slug segment of an event path, or null for any other path. */
export function eventSlugFromPathname(pathname: string): string | null {
  const segment = EVENT_PATH.exec(pathname)?.[1];
  if (!segment || segment.length > MAX_ENCODED_SLUG_LENGTH) return null;
  // Header values must be ASCII; a browser always percent-encodes path bytes.
  return /^[\x21-\x7e]+$/.test(segment) ? segment : null;
}

/** Decode a header value the proxy set; malformed values name no event. */
export function decodeEventSlugHeader(value: string | null | undefined): string | null {
  if (!value || value.length > MAX_ENCODED_SLUG_LENGTH) return null;
  try {
    const slug = decodeURIComponent(value);
    return slug && !slug.includes("/") ? slug : null;
  } catch {
    return null;
  }
}
