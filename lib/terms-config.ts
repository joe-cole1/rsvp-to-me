import { normalizeHttpUrl } from "@/lib/http-url";

export const TERMS_TEXT_MAX_LENGTH = 20000;

/**
 * A TERMS question's text and link as they are stored, or null when either is not
 * allowed. The same rule as TermsConfigSchema (lib/schemas.ts), without zod.
 */
export function normalizeTermsConfig(config: {
  text: string;
  url: string;
}): { text: string; url: string } | null {
  const text = config.text.trim();
  const url = config.url === "" ? "" : normalizeHttpUrl(config.url);
  return text.length > TERMS_TEXT_MAX_LENGTH || url === null ? null : { text, url };
}
