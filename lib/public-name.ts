import { looksLikePhone } from "./phone";

/**
 * The names other people may see. Accounts without a profile name are known by an email
 * address or a phone number, and neither may reach guests. Client components use this too,
 * so keep it free of server imports.
 */

/** A name as others may see it: an address becomes the part before the @, a number the fallback. */
export function maskContactName<F extends string | null>(
  name: string | null | undefined,
  fallback: F
): string | F {
  const shown = name?.trim().replace(/^([^\s@]+)@[^\s@]+$/, "$1");
  return !shown || looksLikePhone(shown) ? fallback : shown;
}

/** The profile name, else the part of the email address before the @, else the fallback. */
export function publicName<F extends string | null>(
  person: { name?: string | null; email?: string | null } | null | undefined,
  fallback: F
): string | F {
  return maskContactName(person?.name, null) ?? maskContactName(person?.email, fallback);
}
