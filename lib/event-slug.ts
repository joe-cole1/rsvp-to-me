// The event URL rule without zod, so the settings page can check a name while the
// host types. EventSlugSchema (lib/event-url-shared.ts) is built from the same limits.

export const EVENT_SLUG_MAX_LENGTH = 80;
export const EVENT_SLUG_PATTERN = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;

/** Whether an already trimmed name is a valid event URL name. */
export function isEventSlug(slug: string): boolean {
  return slug.length <= EVENT_SLUG_MAX_LENGTH && EVENT_SLUG_PATTERN.test(slug);
}

export function retainsRandomCode(slug: string, code: string | null | undefined): boolean {
  return Boolean(code && (slug === code || slug.endsWith(`-${code}`)));
}
