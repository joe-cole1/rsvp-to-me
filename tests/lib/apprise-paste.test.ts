import { it, expect } from "vitest";
import { parseDestination } from "@/lib/apprise/paste-parse";
import { buildReviewedProviderUrl, type ReviewedProviderInput } from "@/lib/apprise/builders";
const id = "1".repeat(18),
  token = "x".repeat(40);
it.each([
  [
    "discord",
    "https://discord.com/api/webhooks/" + id + "/" + token,
    "discord://" + id + "/" + token,
  ],
  [
    "discord",
    "https://discordapp.com/api/webhooks/" + id + "/" + token,
    "discord://" + id + "/" + token,
  ],
  [
    "slack",
    "https://hooks.slack.com/services/T1234567/B1234567/" + token,
    "slack://T1234567/B1234567/" + token,
  ],
  ["ntfy", "https://ntfy.sh/topic", "ntfys://ntfy.sh/topic"],
  ["ntfy", "ntfys://tk_1234567@ntfy.sh/topic", "ntfys://tk_1234567@ntfy.sh/topic"],
  [
    "pushover",
    "pover://" + token + "@" + token + "/device",
    "pover://" + token + "@" + token + "/device",
  ],
  ["pushbullet", "pbul://" + token + "/device", "pbul://" + token + "/device"],
  ["telegram", "tgram://123456:" + token + "/123456", "tgram://123456:" + token + "/123456"],
] as const)("rebuilds %s from fields", (provider, raw, expected) => {
  const fields = parseDestination(provider, raw);
  expect(fields).toEqual(parseDestination(provider, expected));
  expect(buildReviewedProviderUrl({ provider, ...fields } as ReviewedProviderInput)).toBe(expected);
});
it.each([
  "?to=a",
  "?redirect=yes",
  "?cc=b",
  "%2Cmore",
  "/",
  "/extra",
  "#x",
  " abc",
  ",other",
  "\n",
])("rejects suffix %s", (suffix) =>
  expect(parseDestination("ntfy", "https://ntfy.sh/test" + suffix)).toBeNull()
);
it("rejects the wrong service, fan-out and lookalikes", () => {
  for (const raw of [
    "https://ntfу.sh/topic",
    "https://other.invalid/topic",
    "https://ntfy.sh/ALL_DEVICES",
    "https://hooks.slack.com/services/T1234567/B1234567/" + token,
  ])
    expect(parseDestination("ntfy", raw)).toBeNull();
  expect(parseDestination("pushbullet", "pbul://" + token + "/ALL_DEVICES")).toBeNull();
});
