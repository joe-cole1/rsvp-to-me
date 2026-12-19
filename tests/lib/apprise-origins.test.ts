import { expect, it } from "vitest";
import {
  approvedOrigins,
  originAllowed,
  recipientParts,
  registry,
} from "@/lib/apprise/provider-registry.cjs";
import { buildReviewedProviderUrl, type ReviewedProviderInput } from "@/lib/apprise/builders";
import { parseDestination } from "@/lib/apprise/paste-parse";
import { validateGateway } from "@/lib/gateway-policy.cjs";
it("matches exact normalized HTTPS origins without DNS", () => {
  expect(approvedOrigins("https://EXAMPLE.org:443 https://bücher.example")).toEqual([
    "https://example.org",
    "https://xn--bcher-kva.example",
  ]);
  for (const bad of [
    "http://example.org",
    "https://example.org.",
    "https://*.example.org",
    "https://a@b",
    "https://a/a",
    "https://127.1",
    "https://a?x",
    "https://a:65536",
  ])
    expect(approvedOrigins(bad)).toBeNull();
  const map = { apprise_trusted_origins: "https://example.org:8443 https://127.0.0.1" };
  for (const key of ["ntfys", "barks"]) {
    const check = (host: string) => originAllowed(map, "HOST", key, key + "://" + host + "/abc");
    expect(check("EXAMPLE.org:8443")).toBe(true);
    expect(check("example.org")).toBe(false);
    expect(check("sub.example.org:8443")).toBe(false);
    expect(check("127.0.0.1")).toBe(true);
    expect(check("127.0.0.2")).toBe(false);
  }
});
it("parses one structural target per new provider and preserves privacy tiers", () => {
  for (const [key, url, tier] of [
    ["gotifys", "gotifys://example.org/" + "a".repeat(15), "private"],
    ["mmosts", "mmosts://example.org/" + "a".repeat(26), "shared"],
    ["gchat", "gchat://AAAAAAA/" + "a".repeat(39) + "/" + "b".repeat(24), "shared"],
    ["prowl", "prowl://" + "a".repeat(40), "private"],
  ] as const) {
    const fields = parseDestination(key, url)!;
    expect(fields).toBeTruthy();
    expect(recipientParts(key, fields)[0]).toBe(key);
    expect(registry[key].tier).toBe(tier);
    expect(parseDestination(key, url + "?to=other")).toBeNull();
    if (fields.url) {
      expect(originAllowed({}, "ADMIN", key, url)).toBe(false);
      expect(
        originAllowed({ apprise_trusted_origins: "https://example.org" }, "GUEST", key, url)
      ).toBe(true);
    } else
      expect(buildReviewedProviderUrl({ ...fields, provider: key } as ReviewedProviderInput)).toBe(
        url
      );
  }
});
it("accepts a single E.164 sender with Vonage and Telnyx", () => {
  for (const base of ["vonage://abcdef12:abcdefgh@", "telnyx://KEY" + "a".repeat(48) + "@"]) {
    const url = base + "+12025550100";
    expect(validateGateway("sms", url)).toBe(true);
    for (const extra of ["?to=other", "/+12025550101", ",+12025550101"])
      expect(validateGateway("sms", url + extra)).toBe(false);
  }
});
