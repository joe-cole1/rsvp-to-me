import { encryptConfig } from "@/lib/crypto";
import { it, expect, vi, beforeEach } from "vitest";
import { db, truncateAll } from "../helpers/db";
import { recordHealth, FAILURE_NOTICE_THRESHOLD } from "@/lib/notifications/endpoint-health";
const email = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email", () => ({ sendRenderedEmail: email }));
beforeEach(async () => {
  email.mockReset();
  await truncateAll();
});
const failed = { status: "uncertain", reason: "unconfirmed" } as const;
async function fixture() {
  const user = await db.user.create({
    data: { email: "owner@example.test", preferredLocale: "en-US" },
  });
  return db.notificationConnection.create({
    data: {
      userId: user.id,
      channel: "apprise",
      endpointKind: "reviewed_provider",
      providerKey: "discord",
      label: "Test",
      destination: encryptConfig("synthetic endpoint"),
      verifiedAt: new Date(),
    },
  });
}
it("claims one notice per streak under concurrent updates and starts again after acceptance", async () => {
  const endpoint = await fixture();
  await db.signInMethod.updateMany({
    where: { userId: endpoint.userId, service: "email" },
    data: { verifiedAt: new Date() },
  });
  const fail = () => recordHealth(endpoint, failed, "provider_failed");
  const read = () => db.notificationConnection.findUniqueOrThrow({ where: { id: endpoint.id } });
  await Promise.all(Array.from({ length: FAILURE_NOTICE_THRESHOLD + 2 }, fail));
  expect(email).toHaveBeenCalledOnce();
  expect((await read()).consecutiveFailures).toBe(FAILURE_NOTICE_THRESHOLD + 2);
  expect((await read()).lastFailureAt).toBeTruthy();
  await recordHealth(endpoint, { status: "accepted" });
  expect((await read()).lastSuccessAt).toBeTruthy();
  expect((await read()).consecutiveFailures).toBe(0);
  for (let i = 0; i < FAILURE_NOTICE_THRESHOLD; i++) await fail();
  expect(email).toHaveBeenCalledTimes(2);
});
it("ignores stale generations, application timeouts and throttles and never emails an unverified owner", async () => {
  const e = await fixture();
  await recordHealth({ ...e, generation: e.generation + 1 }, failed, "provider_failed");
  await recordHealth(e, failed, "timeout");
  await recordHealth(e, failed, "throttled");
  for (let i = 0; i < FAILURE_NOTICE_THRESHOLD; i++)
    await recordHealth(e, failed, "provider_failed");
  const row = await db.notificationConnection.findUniqueOrThrow({ where: { id: e.id } });
  expect(row.consecutiveFailures).toBe(FAILURE_NOTICE_THRESHOLD);
  expect(row.status).toBe("ACTIVE");
  expect(email).not.toHaveBeenCalled();
});
