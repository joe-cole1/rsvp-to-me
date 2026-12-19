// A stopped startup could never reach the normal notification settings.
// Check the independent credential and the exact proposed transport.
import { randomUUID } from "node:crypto";
import { expect, it, vi, afterEach } from "vitest";
import { issueOperatorCode, readGrant, rotate, lifetime } from "@/lib/recovery/grant";
import { replacement } from "@/lib/recovery/repair";
import { deliver } from "@/lib/recovery/delivery";
import { resolveEffectiveDeliveryDetails } from "@/lib/delivery-policy.cjs";
import { POST } from "@/app/auth/recover/submit/route";
import { NextRequest } from "next/server";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it("expires and supersedes one-use grants without granting normal sign-in", () => {
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  vi.useFakeTimers();
  const first = issueOperatorCode();
  const current = issueOperatorCode();
  expect(readGrant(first)).toBeNull();
  const grant = readGrant(current, true)!;
  expect(grant.stage).toBe("operator");
  expect(readGrant(current)).toBeNull();
  const token = rotate({ ...grant, stage: "choose" });
  expect(readGrant(token)?.stage).toBe("choose");
  vi.advanceTimersByTime(lifetime * 1000);
  expect(readGrant(token)).toBeNull();
});
it("rejects cross-origin forms before reading the operator code", async () => {
  const request = new NextRequest("https://example.test/auth/recover/submit", {
    method: "POST",
    headers: {
      origin: "https://elsewhere.invalid",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: "operator=ignored",
  });
  expect((await POST(request)).status).toBe(403);
});
it("never falls back to stored SMTP for a rejected Cloudflare code", async () => {
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  const account = "a".repeat(32);
  const changes = replacement(
    new URLSearchParams({
      provider: "cloudflare_api",
      account,
      token: randomUUID(),
      from: "sender@example.test",
    }),
    {}
  );
  const details = resolveEffectiveDeliveryDetails({ ...changes, smtp_host: "unused.invalid" });
  const fetch = vi.fn().mockResolvedValue(Response.json({ success: false }));
  vi.stubGlobal("fetch", fetch);
  await expect(deliver(details, "admin@example.test", "12345678")).rejects.toThrow();
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0][0]).toContain(account);
});
it("preserves other channels and rejects incomplete replacements", () => {
  expect(replacement(new URLSearchParams({ provider: "keep" }), {})).toEqual({});
  expect(() =>
    replacement(
      new URLSearchParams({
        provider: "smtp",
        host: "smtp.example.test",
        from: "admin@example.test",
        port: "25",
      }),
      {}
    )
  ).toThrow();
  expect(() =>
    replacement(new URLSearchParams({ provider: "cloudflare", from: "admin@example.test" }), {})
  ).toThrow();
});
