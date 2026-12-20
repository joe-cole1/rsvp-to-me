// #1031 root cause: requestLogin() skipped service resolution on unknown/decoy paths and ran
// deliveryRoutes() inside each eligible() call for cross-channel requests, widening timing
// variance and repeating config decryption per request.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { db, truncateAll } from "../integration/helpers/db";
import * as deliveryRoutesModule from "@/lib/delivery-routes";
import { encryptConfig } from "@/lib/crypto";
import { requestLogin } from "@/lib/auth";

vi.mock("@/lib/rateLimit", () => ({ rateLimit: async () => ({ success: true }) }));
vi.mock("@/lib/clientIp", () => ({ isTrustedIpConfigured: () => false }));

const setConfig = (key: string, value: string) =>
  db.systemConfig.upsert({ where: { key }, create: { key, value }, update: { value } });

beforeEach(async () => {
  await truncateAll();
  vi.stubEnv("ENCRYPTION_KEY", "test-encryption-key-that-is-at-least-32-bytes");
  vi.stubEnv("EMAIL_PROVIDER", "");
  vi.stubEnv("SMTP_HOST", "");
  vi.stubEnv("SMS_PROVIDER", "");
  vi.stubEnv("APPRISE_SMS_URL", "");
  await setConfig("email_provider", "smtp");
  await setConfig("smtp_host", "smtp.example.test");
  await setConfig("smtp_port", "587");
  await setConfig("sms_provider", "apprise");
  await setConfig("sms_enabled", "true");
  await setConfig("apprise_api_url", "https://apprise.example.test");
  await setConfig(
    "apprise_sms_url",
    encryptConfig(
      JSON.stringify({
        server: "https://apprise.example.test",
        channel: "sms",
        raw: "msgbird://1234567890123456789012345/+14155550100",
      })
    )
  );
  await db.user.create({
    data: {
      id: "u1",
      email: "known@example.test",
      phone: "+14155550100",
      role: "HOST",
      activatedAt: new Date(),
    },
  });
  await db.signInMethod.updateMany({
    where: { userId: "u1" },
    data: { verifiedAt: new Date() },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("resolves delivery routes exactly once for known same-channel, cross-channel, unknown, and decoy requests", async () => {
  const spy = vi.spyOn(deliveryRoutesModule, "deliveryRoutes");

  // Known same-channel (email -> email)
  spy.mockClear();
  const same = await requestLogin("known@example.test", undefined, undefined, {
    source: "email",
    target: "email",
  });
  expect(same.challenge).not.toBeNull();
  expect(spy).toHaveBeenCalledTimes(1);

  // Known cross-channel (email -> sms) shares one resolution across both eligible() checks
  spy.mockClear();
  const cross = await requestLogin("known@example.test", undefined, undefined, {
    source: "email",
    target: "sms",
  });
  expect(cross.challenge).not.toBeNull();
  expect(cross.challenge?.record.channel).toBe("sms");
  expect(cross.challenge?.record.destination).toBe("+14155550100");
  expect(spy).toHaveBeenCalledTimes(1);

  // Unknown identifier still runs one resolution
  spy.mockClear();
  const unknown = await requestLogin("nobody@example.test", undefined, undefined, {
    source: "email",
    target: "email",
  });
  expect(unknown.challenge).toBeNull();
  expect(spy).toHaveBeenCalledTimes(1);

  // Decoy request still runs one resolution
  spy.mockClear();
  const decoy = await requestLogin("known@example.test", undefined, undefined, {
    source: "email",
    target: "email",
    decoy: true,
  });
  expect(decoy.challenge).toBeNull();
  expect(spy).toHaveBeenCalledTimes(1);
});

it("reflects live provider configuration changes immediately between requests (no stale cache)", async () => {
  const first = await requestLogin("known@example.test", undefined, undefined, {
    source: "email",
    target: "email",
  });
  expect(first.challenge).not.toBeNull();

  await setConfig("smtp_host", "");
  const disabled = await requestLogin("known@example.test", undefined, undefined, {
    source: "email",
    target: "email",
  });
  expect(disabled.challenge).toBeNull();

  await setConfig("smtp_host", "smtp.example.test");
  const restored = await requestLogin("known@example.test", undefined, undefined, {
    source: "email",
    target: "email",
  });
  expect(restored.challenge).not.toBeNull();
});
