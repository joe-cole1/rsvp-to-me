// #986: auth quotas stored raw normalized contacts and IPs in RateLimit.
// Use the real PostgreSQL counter so this checks persisted keys and windows.
import { randomUUID, createHmac } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { authRateKey } from "@/lib/auth-rate-key";
import { rateLimit, cleanupRateLimits } from "@/lib/rateLimit";
const keys: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await db.rateLimit.deleteMany({ where: { key: { in: keys } } });
  keys.length = 0;
});
it("persists six distinct, keyed authentication buckets and honors active windows", async () => {
  const secret = randomUUID();
  vi.stubEnv("ENCRYPTION_KEY", secret);
  const email = randomUUID() + "@example.test",
    ip = "203.0.113.17",
    phone = "+15550123456";
  for (const purpose of ["magic-link", "signin-code", "register"] as const) {
    for (const kind of ["id", "ip"] as const) {
      const value = kind === "ip" ? ip : purpose === "signin-code" ? phone : email;
      const key = authRateKey(kind, purpose, value);
      const digest = createHmac("sha256", secret)
        .update(JSON.stringify(["auth-rate:v1", kind, purpose, value]))
        .digest("hex");
      expect(key).toBe([kind, digest, purpose].join(":"));
      keys.push(key);
      const limit =
        purpose === "register" ? 3 : kind === "ip" ? 20 : purpose === "magic-link" ? 5 : 10;
      const seconds = purpose === "register" ? 3600 : 600;
      const results = await Promise.all(
        Array.from({ length: limit + 1 }, () => rateLimit(key, limit, seconds))
      );
      expect(results.filter((r) => r.success)).toHaveLength(limit);
      expect(new Set(results.map((r) => r.reset.getTime())).size).toBe(1);
    }
  }
  const rows = await db.rateLimit.findMany({ where: { key: { in: keys } } });
  expect(rows).toHaveLength(6);
  for (const value of [ip, email, phone, secret]) expect(JSON.stringify(rows)).not.toContain(value);
  vi.stubEnv("ENCRYPTION_KEY", randomUUID());
  expect(authRateKey("id", "magic-link", email)).not.toBe(keys[0]);
  vi.stubEnv("ENCRYPTION_KEY", "");
  vi.stubEnv("SESSION_SECRET", secret);
  expect(authRateKey("id", "magic-link", email)).toBe(keys[0]);
});
it("uses fresh allowances and leaves legacy counters alone until normal expiry", async () => {
  const email = randomUUID() + "@example.test";
  const legacy = "id:" + email + ":magic-link";
  const key = authRateKey("id", "magic-link", email);
  keys.push(legacy, key);
  await db.rateLimit.create({
    data: { key: legacy, points: 5, expireAt: new Date(Date.now() + 60000) },
  });
  expect(await rateLimit(key, 5, 600)).toMatchObject({ success: true, remaining: 4 });
  expect((await db.rateLimit.findUniqueOrThrow({ where: { key: legacy } })).points).toBe(5);
  await db.rateLimit.update({ where: { key: legacy }, data: { expireAt: new Date(0) } });
  await cleanupRateLimits();
  expect(await db.rateLimit.findUnique({ where: { key: legacy } })).toBeNull();
  expect((await db.rateLimit.findUniqueOrThrow({ where: { key } })).points).toBe(1);
});
