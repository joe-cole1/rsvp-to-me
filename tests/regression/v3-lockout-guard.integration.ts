// Root cause (v3.0.0 audit F-05): the lockout check counted everyone with an RSVP,
// so one guest who only had a phone number made text messages impossible to turn
// off. Only an administrator losing access may stop a change. Everyone else is
// counted, confirmed, and counted again inside the saving transaction.
import "@/tests/helpers/english-request-locale";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { db, truncateAll } from "@/tests/integration/helpers/db";
import { encryptConfig } from "@/lib/crypto";

const session = { userId: "admin", sessionId: "admin-session" };
vi.mock("@/lib/auth-guards", () => ({ assertAdmin: async () => session }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: vi.fn() }) }));

import { configureGateway, previewDelivery } from "@/app/actions/gateways";
import { changeSignInSettings, loadSignInSettings } from "@/app/actions/signin-settings";
import { previewBotChange, saveTelegramBotToken } from "@/lib/apprise/telegram";
import { sealGateway } from "@/lib/apprise/gateways";

const server = "http://apprise:8000";
const phone = "+15550001001";
const smsOff = { type: "enabled", service: "sms", enabled: false };

/** Someone with exactly one working sign-in method. */
async function person(id: string, service: "sms" | "passkey" | "telegram", role = "GUEST") {
  await db.user.create({
    data: {
      id,
      role: role as "GUEST" | "ADMIN",
      activatedAt: new Date(),
      phone: service === "sms" ? phone.slice(0, -1) + id.length : null,
    },
  });
  if (service === "sms")
    await db.signInMethod.updateMany({ where: { userId: id }, data: { verifiedAt: new Date() } });
  else
    await db.signInMethod.create({
      data: {
        userId: id,
        kind: service === "passkey" ? "passkey" : "delivery",
        service,
        verifiedAt: new Date(),
        ...(service === "passkey"
          ? {
              passkey: {
                create: {
                  name: "Phone",
                  credentialId: id,
                  publicKey: new Uint8Array([1]),
                  counter: BigInt(0),
                  aaguid: "fixture",
                  backupEligible: true,
                  backedUp: false,
                  transports: [],
                  rpId: "example.test",
                },
              },
            }
          : {
              delivery: {
                create: {
                  channel: "telegram",
                  botId: "123456789",
                  destination: "1234567" + id.length,
                },
              },
            }),
      },
    });
}
const setting = async (key: string) =>
  (await db.systemConfig.findUnique({ where: { key } }))?.value;

beforeEach(async () => {
  await truncateAll();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://example.test");
  for (const key of ["APPRISE_API_URL", "APPRISE_API_AUTH", "APPRISE_SMS_URL", "SMS_PROVIDER"])
    vi.stubEnv(key, "");
  vi.stubEnv("EMAIL_PROVIDER", "smtp");
  vi.stubEnv("SMTP_HOST", "smtp.example.test");
  // The administrator making the change always keeps email.
  await db.user.create({
    data: { id: "admin", role: "ADMIN", email: "admin@example.test", activatedAt: new Date() },
  });
  await db.signInMethod.updateMany({ data: { verifiedAt: new Date() } });
  await db.session.create({
    data: {
      id: session.sessionId,
      userId: "admin",
      token: "fixture",
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  await db.systemConfig.createMany({
    data: Object.entries({
      apprise_api_url: server,
      sms_provider: "apprise",
      apprise_sms_url: sealGateway("sms", "msgbird://" + "a".repeat(25) + "/" + phone, server),
      telegram_bot_id: "123456789",
      telegram_bot_username: "fixture_bot",
      telegram_bot_token: encryptConfig("123456789:" + "A".repeat(35)),
      telegram_server: server,
    }).map(([key, value]) => ({ key, value })),
  });
});
afterEach(() => vi.unstubAllEnvs());

it("turns off texts despite a text-only guest, once the count is confirmed", async () => {
  await person("guest", "sms");
  const preview = await previewDelivery(smsOff);
  expect(preview).toMatchObject({ blocked: 0, affected: 1 });
  expect(await configureGateway(smsOff, preview.revision)).toEqual({ ok: true });
  expect(await setting("sms_enabled")).toBe("false");
});
it("refuses a confirmation that no longer matches, and protects an administrator", async () => {
  await person("guest", "sms");
  const first = await previewDelivery(smsOff);
  await person("another", "sms");
  expect(await configureGateway(smsOff, first.revision)).toEqual({ error: "settingsChanged" });
  const second = await previewDelivery(smsOff);
  expect(second.affected).toBe(2);
  await db.user.update({ where: { id: "guest" }, data: { role: "ADMIN" } });
  expect(await configureGateway(smsOff, second.revision)).toEqual({ error: "settingsChanged" });
  const third = await previewDelivery(smsOff);
  expect(third).toMatchObject({ blocked: 1, affected: 1 });
  expect(await configureGateway(smsOff, third.revision)).toEqual({ error: "administratorLockout" });
  expect(await setting("sms_enabled")).toBeUndefined();
});
it("applies the same rule to passkeys", async () => {
  await person("guest", "passkey");
  const off = { id: "passkey", enabled: false };
  const { version } = await loadSignInSettings();
  const preview = await changeSignInSettings(off, version);
  if (preview.state !== "preview") throw new Error("Expected a preview");
  expect(preview).toMatchObject({ blocked: 0, affected: 1 });
  await person("another", "passkey");
  expect(await changeSignInSettings(off, version, preview.token)).toEqual({ state: "stale" });
  await db.user.update({ where: { id: "another" }, data: { role: "ADMIN" } });
  const blocked = await changeSignInSettings(off, version);
  if (blocked.state !== "preview") throw new Error("Expected a preview");
  expect(blocked.blocked).toBe(1);
  expect((await changeSignInSettings(off, version, blocked.token)).state).toBe("preview");
  await db.user.delete({ where: { id: "another" } });
  expect((await changeSignInSettings(off, version, preview.token)).state).toBe("saved");
});
it("applies the same rule to removing the Telegram bot", async () => {
  await person("guest", "telegram");
  const preview = await previewBotChange("", session.sessionId);
  expect(preview).toMatchObject({ blocked: 0, affected: 1 });
  await person("another", "telegram", "ADMIN");
  const blocked = await previewBotChange("", session.sessionId);
  expect(blocked).toMatchObject({ blocked: 1, affected: 1 });
  for (const { revision } of [preview, blocked])
    await expect(saveTelegramBotToken("", { admin: session, revision })).rejects.toThrow();
  expect(await setting("telegram_bot_id")).toBe("123456789");
  await db.user.delete({ where: { id: "another" } });
  expect(
    await saveTelegramBotToken("", { admin: session, revision: preview.revision })
  ).toMatchObject({ status: "cleared" });
});
