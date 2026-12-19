// #847 root cause: read/upsert/update races reset or over-admit a DB window,
// and expired rows blocked reuse of the bucket. Exercise real PostgreSQL.
import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "@/lib/db";
import { rateLimit } from "@/lib/rateLimit";
const prefix = `issue-847:${randomUUID()}:`;
const usedKeys: string[] = [];
const key = () => {
  const value = prefix + randomUUID();
  usedKeys.push(value);
  return value;
};
afterAll(async () => {
  await db.rateLimit.deleteMany({ where: { key: { startsWith: prefix } } });
});

describe("#847: atomic PostgreSQL rate windows", () => {
  it.each(["new", "expired", "active"])(
    "admits exactly the remaining quota under concurrent %s-window requests",
    async (state) => {
      const bucket = key();
      if (state !== "new")
        await db.rateLimit.create({
          data: {
            key: bucket,
            points: state === "expired" ? 99 : 3,
            expireAt: new Date(Date.now() + (state === "expired" ? -60000 : 60000)),
          },
        });
      const results = await Promise.all(Array.from({ length: 20 }, () => rateLimit(bucket, 5, 60)));
      expect(results.filter((result) => result.success)).toHaveLength(state === "active" ? 2 : 5);
      expect(new Set(results.map((result) => result.reset.getTime())).size).toBe(1);
      expect(results.every((result) => result.remaining >= 0)).toBe(true);
      expect((await db.rateLimit.findUniqueOrThrow({ where: { key: bucket } })).points).toBe(
        state === "active" ? 23 : 20
      );
    }
  );
  it("keeps the stored deadline on an allowed hit even when the requested duration differs", async () => {
    const bucket = key();
    const expireAt = new Date(Date.now() + 30000);
    await db.rateLimit.create({ data: { key: bucket, points: 1, expireAt } });
    expect(await rateLimit(bucket, 5, 60)).toEqual({
      success: true,
      limit: 5,
      remaining: 3,
      reset: expireAt,
    });
    expect(await db.rateLimit.findUniqueOrThrow({ where: { key: bucket } })).toMatchObject({
      points: 2,
      expireAt,
    });
  });
  it("does not extend a blocked DB window and starts a new window after expiry", async () => {
    const bucket = key();
    const expireAt = new Date(Date.now() + 5000);
    await db.rateLimit.create({ data: { key: bucket, points: 5, expireAt } });
    const blocked = await rateLimit(bucket, 5, 60);
    expect(blocked.success).toBe(false);
    expect(blocked.reset.getTime()).toBe(expireAt.getTime());
    await db.rateLimit.update({
      where: { key: bucket },
      data: { expireAt: new Date(Date.now() - 1) },
    });
    expect(await rateLimit(bucket, 5, 60)).toMatchObject({ success: true, remaining: 4 });
  });
});
