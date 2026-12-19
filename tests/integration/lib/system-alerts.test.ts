import { it, expect, vi, beforeEach } from "vitest";
import { db, truncateAll } from "../helpers/db";
import { dispatchSystemAlert } from "@/lib/notifications/system-alerts";
import { projectAppriseTierPayload } from "@/lib/notifications/channels";
const email = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email", () => ({ sendSystemEmail: email }));
beforeEach(async () => {
  email.mockReset();
  await truncateAll();
  for (const role of ["ADMIN", "HOST"] as const)
    await db.user.create({
      data: { email: role.toLowerCase() + "@example.test", preferredLocale: "en-US", role },
    });
  await db.signInMethod.updateMany({
    where: { service: "email" },
    data: { verifiedAt: new Date() },
  });
});
it("deduplicates alerts and checks for demotion after queueing", async () => {
  await Promise.all([dispatchSystemAlert("backup"), dispatchSystemAlert("backup")]);
  expect(email).toHaveBeenCalledOnce();
  const [message, guard] = email.mock.calls[0];
  expect(message.to).toBe("admin@example.test");
  expect(message.text).toContain("A scheduled backup failed.");
  expect(await guard.authorize()).toBe(true);
  await db.user.updateMany({ where: { role: "ADMIN" }, data: { role: "HOST" } });
  expect(await guard.authorize()).toBe(false);
});
it("requires independent mail for degradation and projects only approved shared fields", async () => {
  await dispatchSystemAlert("degraded");
  expect(email).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ independent: true })
  );
  expect(
    projectAppriseTierPayload(
      "shared",
      "system_alerts",
      { summary: "Safe", guest_name: "Private" },
      false
    )
  ).toEqual({ summary: "Safe" });
});
