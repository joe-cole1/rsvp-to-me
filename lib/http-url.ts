// The host-supplied link rule (SEC-36) without zod, so client components can apply it
// too. HttpUrlSchema (lib/schemas.ts) is built from the same pieces.

export const HTTP_URL_MAX_LENGTH = 1000;

/** Auto-prefixes a bare "zoom.us/j/…" paste; an explicit scheme is left as it is. */
export const withHttpScheme = (url: string) =>
  /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url) ? url : `https://${url}`;

export const isHttpUrl = (url: string) => /^https?:\/\//i.test(url);

/** The link as it is stored, or null when it may not be saved. */
export function normalizeHttpUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > HTTP_URL_MAX_LENGTH) return null;
  const url = withHttpScheme(trimmed);
  return isHttpUrl(url) ? url : null;
}
