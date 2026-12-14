/** Shared identity normalization: remove presentation punctuation, preserve country codes. */
export function normalizePhone(value: string): string {
  return value.trim().replace(/[\s().-]/g, "");
}
