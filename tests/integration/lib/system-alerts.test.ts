import { it, expect, vi, beforeEach } from "vitest";
import { db, truncateAll } from "../helpers/db";
import { dispatchSystemAlert } from "@/lib/notifications/system-alerts";
import { assertSharedPayloadSafe, projectAppriseTierPayload } from "@/lib/notifications/channels";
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
it.each([
  ["en-US", /[A-Z][a-z]{2} \d{1,2}, \d{4}.*UTC/],
  ["de-DE", /\d{2}\.\d{2}\.\d{4}.*UTC/],
  ["es-ES", /\d{1,2} \S+ \d{4}.*UTC/],
  ["nl-NL", /\d{1,2} \S+ \d{4}.*UTC/],
])("shows a labelled time in the administrator's language (%s)", async (preferredLocale, time) => {
  await db.user.updateMany({ where: { role: "ADMIN" }, data: { preferredLocale } });
  await dispatchSystemAlert("backup");
  const { text } = email.mock.calls[0][0];
  expect(text).toMatch(time);
  expect(text).not.toMatch(/\dT\d/);
  expect(assertSharedPayloadSafe(text, { isPublicTitle: false }).ok).toBe(true);
});
