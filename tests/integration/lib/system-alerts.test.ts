import { it, expect, vi, beforeEach, afterEach } from "vitest";
import { db, truncateAll } from "../helpers/db";
import { encryptConfig } from "@/lib/crypto";
import { dispatchSystemAlert } from "@/lib/notifications/system-alerts";
import { assertSharedPayloadSafe, projectAppriseTierPayload } from "@/lib/notifications/channels";
const email = vi.hoisted(() => vi.fn());
const apprise = vi.hoisted(() => vi.fn());
vi.mock("@/lib/email", () => ({ sendSystemEmail: email }));
vi.mock("@/lib/apprise/client", () => ({ sendAppriseNotificationWithSignal: apprise }));
beforeEach(async () => {
  email.mockReset();
  apprise.mockReset().mockResolvedValue({ status: "accepted" });
  vi.stubEnv("ENCRYPTION_KEY", "test-encryption-key-that-is-at-least-32-bytes");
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
afterEach(() => vi.unstubAllEnvs());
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
it.each(["https://rsvp.yourdomain.com", "https://notifications.example.com"])(
  "delivers shared-tier Apprise backup alerts when NEXT_PUBLIC_APP_URL is %s (F-01)",
  async (appUrl) => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", appUrl);
    const server = "https://apprise.example.test";
    await db.systemConfig.createMany({
      data: [
        { key: "apprise_api_url", value: server },
        { key: "push_discord", value: "true" },
      ],
    });
    const admin = await db.user.findFirstOrThrow({ where: { role: "ADMIN" } });
    await db.notificationSettings.create({
      data: {
        id: `profile:${admin.id}`,
        userId: admin.id,
        channels: ["email", "apprise"],
        categories: { create: [{ category: "system_alerts", channels: ["email", "apprise"] }] },
      },
    });
    await db.notificationConnection.create({
      data: {
        userId: admin.id,
        channel: "apprise",
        providerKey: "discord",
        endpointKind: "reviewed_provider",
        status: "ACTIVE",
        selected: true,
        verifiedAt: new Date(),
        destination: encryptConfig(
          JSON.stringify({
            userId: admin.id,
            provider: "discord",
            server,
            urls: "discord://123456789012345678/test-token",
          })
        ),
      },
    });
    await dispatchSystemAlert("backup");
    expect(apprise).toHaveBeenCalledOnce();
    expect(apprise.mock.calls[0][1].body).toContain(`${appUrl}/admin?tab=backups`);
  }
);
it.each(["backup", "grant", "revoke", "degraded"] as const)(
  "still emails admins for %s alerts when email_enabled is false, respecting per-admin preference (F-02)",
  async (kind) => {
    await db.systemConfig.create({ data: { key: "email_enabled", value: "false" } });
    await dispatchSystemAlert(kind);
    expect(email).toHaveBeenCalledOnce();
    expect(await email.mock.calls[0][1].authorize()).toBe(true);

    email.mockReset();
    await db.rateLimit.deleteMany({ where: { key: `system-alert:${kind}` } });
    const admin = await db.user.findFirstOrThrow({ where: { role: "ADMIN" } });
    await db.notificationSettings.create({
      data: {
        id: `profile:${admin.id}`,
        userId: admin.id,
        channels: ["email", "apprise"],
        categories: { create: [{ category: "system_alerts", channels: [] }] },
      },
    });
    await dispatchSystemAlert(kind);
    expect(email).not.toHaveBeenCalled();
  }
);
