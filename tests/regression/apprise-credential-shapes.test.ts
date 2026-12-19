// #1055 root cause: credential patterns were written from made-up fixtures, so real Telnyx keys,
// Gotify tokens, padded Google Chat tokens and browser-copied origins were rejected.
import { expect, it } from "vitest";
import { buildReviewedProviderUrl } from "@/lib/apprise/builders";
import { parseDestination } from "@/lib/apprise/paste-parse";
import { approvedOrigins, invalidOrigin } from "@/lib/apprise/provider-registry.cjs";
import { validateGateway } from "@/lib/gateway-policy.cjs";

const key = "k".repeat(39);
const token = "t".repeat(43);

it("accepts Telnyx V2 keys", () => {
  const url = (secret: string) => `telnyx://KEY${secret}@+12025550100`;
  expect(validateGateway("sms", url("a".repeat(32) + "_" + "b".repeat(22)))).toBe(true);
  expect(validateGateway("sms", url("short"))).toBe(false);
});

it.each([
  ["v2", "A" + "b".repeat(14)],
  ["v2 with a dot", "A.bcdefgh.ijk_-"],
  ["v3", "gtfya." + "c".repeat(43)],
])("accepts a Gotify %s token", (_, value) => {
  const url = "gotifys://push.example.org/" + value;
  expect(parseDestination("gotifys", url)).toEqual({ url });
});

it("rejects Gotify client tokens and extra path segments", () => {
  for (const value of ["gtfyc." + "c".repeat(43), "a/" + "b".repeat(15), "b".repeat(16)])
    expect(parseDestination("gotifys", "gotifys://push.example.org/" + value)).toBeNull();
});

it.each(["", "=", "%3D", "%3d"])("accepts a Google Chat token ending in '%s'", (padding) => {
  const padded = token + (padding && "=");
  const expected = { space: "AAAAAAA", chatKey: key, chatToken: padded };
  for (const url of [
    `https://chat.googleapis.com/v1/spaces/AAAAAAA/messages?key=${key}&token=${token}${padding}`,
    `gchat://AAAAAAA/${key}/${token}${padding}`,
  ])
    expect(parseDestination("gchat", url)).toEqual(expected);
  // The same token typed into its own field.
  expect(
    buildReviewedProviderUrl({ provider: "gchat", ...expected, chatToken: token + padding })
  ).toBe(`gchat://AAAAAAA/${key}/${encodeURIComponent(padded)}`);
});

it("accepts only the exact Google Chat webhook address", () => {
  const query = `?key=${key}&token=${token}`;
  for (const url of [
    "https://chat.googleapis.com.example.org/v1/spaces/AAAAAAA/messages" + query,
    "http://chat.googleapis.com/v1/spaces/AAAAAAA/messages" + query,
    "https://chat.googleapis.com/v1/spaces/AAAAAAA/messages" + query + "&threadKey=other",
    "https://chat.googleapis.com/v1/spaces/AAAAAAA/members" + query,
    `gchat://AAAAAAA/${key}/${token}%2Fother`,
  ])
    expect(parseDestination("gchat", url)).toBeNull();
});

it("normalizes a trailing slash and names the entry that needs correcting", () => {
  expect(approvedOrigins("https://push.example.org/ https://push.example.org")).toEqual([
    "https://push.example.org",
  ]);
  expect(invalidOrigin(" https://a.example/  https://b.example/path ")).toBe(
    "https://b.example/path"
  );
  expect(invalidOrigin("https://a.example")).toBeNull();
  expect(invalidOrigin("")).toBeNull();
  expect(approvedOrigins("https://a.example//")).toBeNull();
});
