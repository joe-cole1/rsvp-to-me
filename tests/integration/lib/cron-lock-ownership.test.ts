// #849/#991 regression companion: verify PostgreSQL CronLock lease
// acquisition, expired takeover, and ownership-checked release preserve a
// successor's lock after the original owner's lease expires.
import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { db } from "../helpers/db";
import { acquireCronLock, releaseCronLock } from "@/lib/cron-lock";

const jobs: string[] = [];

afterEach(async () => {
  for (const jobName of jobs.splice(0)) {
    await db.cronLock.deleteMany({ where: { jobName } });
  }
});

describe("#849/#991 PostgreSQL cron-lock ownership", () => {
  it("prevents concurrent acquisition and never releases a successor after expiry", async () => {
    const jobName = `test:cron:${randomUUID()}`;
    jobs.push(jobName);

    const oldToken = await acquireCronLock(jobName, 60);
    expect(oldToken).toEqual(expect.any(String));

    // Active lease blocks a competing instance.
    expect(await acquireCronLock(jobName, 60)).toBeNull();

    // Expire the lease using PostgreSQL's own clock (no wall-clock sleep).
    await db.$executeRaw`
      UPDATE "CronLock"
      SET "expireAt" = CURRENT_TIMESTAMP - INTERVAL '1 second'
      WHERE "jobName" = ${jobName}
    `;

    const newToken = await acquireCronLock(jobName, 60);
    expect(newToken).toEqual(expect.any(String));
    expect(newToken).not.toBe(oldToken);

    // Stale owner cannot delete successor's row.
    expect(await releaseCronLock(jobName, oldToken!)).toBe(false);
    const active = await db.cronLock.findUnique({ where: { jobName } });
    expect(active?.owner).toBe(newToken);

    // Current owner releases cleanly.
    expect(await releaseCronLock(jobName, newToken!)).toBe(true);
    expect(await db.cronLock.findUnique({ where: { jobName } })).toBeNull();
  });
});
