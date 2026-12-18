// The settings page checks event URL names and terms links without loading zod. The
// server still decides with the schemas, so both must accept and store the same values.
import { describe, expect, it } from "vitest";
import { EVENT_SLUG_MAX_LENGTH, isEventSlug } from "@/lib/event-slug";
import { EventSlugSchema } from "@/lib/event-url-shared";
import { HTTP_URL_MAX_LENGTH, normalizeHttpUrl } from "@/lib/http-url";
import { HttpUrlSchema, TermsConfigSchema } from "@/lib/schemas";
import { normalizeTermsConfig, TERMS_TEXT_MAX_LENGTH } from "@/lib/terms-config";

const parsed = <T>(result: { success: true; data: T } | { success: false }) =>
  result.success ? result.data : null;

describe("event URL names", () => {
  it.each([
    ["a", true],
    ["Summer-Party-2030", true],
    ["  summer-party  ", true],
    ["a".repeat(EVENT_SLUG_MAX_LENGTH), true],
    ["a".repeat(EVENT_SLUG_MAX_LENGTH + 1), false],
    ["", false],
    ["   ", false],
    ["-party", false],
    ["party-", false],
    ["summer--party", false],
    ["summer party", false],
    ["summer_party", false],
    ["été", false],
    ["party\n", true],
    ["party\nnight", false],
    ["../admin", false],
    ["🎉", false],
  ])("treats %j like EventSlugSchema (%s)", (value, valid) => {
    const slug = value.trim();
    expect(isEventSlug(slug)).toBe(valid);
    expect(parsed(EventSlugSchema.safeParse(value))).toBe(valid ? slug : null);
  });
});

const url = (length: number) => "https://example.com/".padEnd(length, "a");
const LINKS: [string, string | null][] = [
  ["https://example.com/terms", "https://example.com/terms"],
  ["HTTP://example.com", "HTTP://example.com"],
  ["  https://example.com  ", "https://example.com"],
  ["example.com/waiver", "https://example.com/waiver"],
  ["//example.com", "https:////example.com"],
  ["not a link", "https://not a link"],
  ["javascript:alert(1)", null],
  ["JavaScript:alert(1)", null],
  ["  javascript:alert(1)", null],
  ["data:text/html,<script>x</script>", null],
  ["ftp://example.com", null],
  ["mailto:host@example.com", null],
  ["localhost:3000", null],
  ["http:example.com", null],
  ["   ", null],
  [url(HTTP_URL_MAX_LENGTH), url(HTTP_URL_MAX_LENGTH)],
  [url(HTTP_URL_MAX_LENGTH + 1), null],
  ["a".repeat(HTTP_URL_MAX_LENGTH), `https://${"a".repeat(HTTP_URL_MAX_LENGTH)}`],
];

describe("host-supplied links (SEC-36)", () => {
  it.each([...LINKS, ["", null] as [string, null]])(
    "treats %j like HttpUrlSchema",
    (value, stored) => {
      expect(normalizeHttpUrl(value)).toBe(stored);
      expect(parsed(HttpUrlSchema.safeParse(value))).toBe(stored);
    }
  );
});

describe("terms questions", () => {
  const same = (config: { text: string; url: string }, stored: typeof config | null) => {
    expect(normalizeTermsConfig(config)).toEqual(stored);
    expect(parsed(TermsConfigSchema.safeParse(config))).toEqual(stored);
  };

  it.each(LINKS)("treats the link %j like TermsConfigSchema", (value, stored) => {
    same(
      { text: " House rules ", url: value },
      stored === null ? null : { text: "House rules", url: stored }
    );
  });

  it("allows no link and no text", () => {
    same({ text: "", url: "" }, { text: "", url: "" });
    same({ text: "Rules", url: "" }, { text: "Rules", url: "" });
  });

  it("limits the text in UTF-16 units, after trimming", () => {
    const longest = "a".repeat(TERMS_TEXT_MAX_LENGTH);
    same({ text: ` ${longest} `, url: "" }, { text: longest, url: "" });
    same({ text: `${longest}a`, url: "" }, null);
    same({ text: "🎉".repeat(TERMS_TEXT_MAX_LENGTH / 2 + 1), url: "" }, null);
  });
});
