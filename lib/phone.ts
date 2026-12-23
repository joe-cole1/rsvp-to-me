/** Shared identity normalization: remove presentation punctuation, preserve country codes. */
export function normalizePhone(value: string): string {
  return value.trim().replace(/[\s().-]/g, "");
}

export function looksLikePhone(s: string): boolean {
  // Accepts +1234567890 or 10+ digit strings with optional spaces/dashes/parens
  return /^\+?[\d\s\-().]{7,}$/.test(s.trim()) && s.replace(/\D/g, "").length >= 7;
}

/**
 * Texts are only sent to numbers with a country code. New numbers must have one;
 * a missing code is reported, never guessed.
 */
export function hasCountryCode(value: string): boolean {
  return /^\+[1-9]\d{6,14}$/.test(normalizePhone(value));
}
