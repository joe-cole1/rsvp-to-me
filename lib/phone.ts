/** Shared identity normalization: remove presentation punctuation, preserve country codes. */
export function normalizePhone(value: string): string {
  return value.trim().replace(/[\s().-]/g, "");
}

/**
 * Texts are only sent to numbers with a country code. New numbers must have one;
 * a missing code is reported, never guessed.
 */
export function hasCountryCode(value: string): boolean {
  return /^\+[1-9]\d{6,14}$/.test(normalizePhone(value));
}
