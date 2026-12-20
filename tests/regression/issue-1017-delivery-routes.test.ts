// Root cause: advertised delivery methods and lockout protection counted toggles
// without checking that the selected, destination-compatible transport existed.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { encryptConfig } from "@/lib/crypto";
import { deliveryRoutes, supportsDestination } from "@/lib/delivery-routes";
import { sealGateway } from "@/lib/apprise/gateways";

const server = "http://apprise:8000";
const smtp = { email_provider: "smtp", smtp_host: "smtp.example.test", smtp_port: "587" };
const smsGateway = "msgbird://" + "a".repeat(25) + "/+15550001001";
beforeEach(() => {
  for (const key of [
    "APPRISE_API_URL",
    "APPRISE_API_AUTH",
    "APPRISE_EMAIL_URL",
    "APPRISE_SMS_URL",
    "EMAIL_PROVIDER",
    "EMAIL_FROM",
    "SMTP_HOST",
    "SMTP_PORT",
    "SMTP_USER",
    "SMTP_PASS",
    "SMTP_SECURE",
    "TWILIO_ACCOUNT_SID",
    "TWILIO_PHONE_NUMBER",
    "TWILIO_AUTH_TOKEN",
    "CLOUDFLARE_ACCOUNT_ID",
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_WORKER_EMAIL_URL",
    "CLOUDFLARE_WORKER_API_SECRET",
  ])
    vi.stubEnv(key, "");
  vi.stubEnv("ENCRYPTION_KEY", "fixture-only");
});
afterEach(() => vi.unstubAllEnvs());

it("preserves local console sign-in only outside production and keeps guest email independent", async () => {
  expect((await deliveryRoutes({})).email).toBeTruthy();
  vi.stubEnv("NODE_ENV", "production");
  expect((await deliveryRoutes({})).email).toBeUndefined();
  const current = await deliveryRoutes(smtp);
  expect(current.email).toBeTruthy();
  expect(await deliveryRoutes({ ...smtp, email_enabled: "false" })).toEqual(current);
  expect((await deliveryRoutes({ ...smtp, smtp_port: "65536" })).email).toBeUndefined();
  expect((await deliveryRoutes({ ...smtp, smtp_user: "sender" })).email).toBeUndefined();
  vi.stubEnv("SMTP_PASS", "fixture");
  const db = { ...smtp, smtp_user: "sender" };
  const stored = await deliveryRoutes({ ...db, smtp_pass: encryptConfig("fixture") });
  expect((await deliveryRoutes(db)).email).toBeUndefined();
  vi.stubEnv("SMTP_HOST", smtp.smtp_host);
  expect(await deliveryRoutes(db)).toEqual(stored);
  expect((await deliveryRoutes({ ...db, smtp_pass: encryptConfig("other") })).email).not.toBe(
    stored.email
  );
});

it("uses the selected Cloudflare provider, blocks retired Worker fallback, and rejects damaged credentials", async () => {
  const worker = {
    email_provider: "cloudflare",
    cloudflare_worker_email_url: "https://mail.example.test",
  };
  expect((await deliveryRoutes(worker)).email).toBeUndefined();
  expect((await deliveryRoutes({ ...smtp, ...worker })).email).toBeUndefined();
  vi.stubEnv("EMAIL_PROVIDER", "smtp");
  expect(await deliveryRoutes({ ...smtp, ...worker })).toEqual(await deliveryRoutes(smtp));
  vi.stubEnv("EMAIL_PROVIDER", "");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "a".repeat(32));
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "fixture");
  const api = { email_provider: "cloudflare_api" };
  expect((await deliveryRoutes(api)).email).toBeTruthy();
  expect(
    (await deliveryRoutes({ ...api, cloudflare_account_id: "invalid" })).email
  ).toBeUndefined();
  expect((await deliveryRoutes({ ...smtp, email_provider: "apprise" })).email).toBeUndefined();
});

it("requires a configured Apprise SMS gateway and fails closed for retired or damaged credentials", async () => {
  vi.stubEnv("TWILIO_ACCOUNT_SID", "fixture");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "fixture");
  vi.stubEnv("TWILIO_PHONE_NUMBER", "+15550001001");
  expect((await deliveryRoutes({})).sms).toBeUndefined();
  expect((await deliveryRoutes({ sms_provider: "twilio" })).sms).toBeUndefined();
  expect((await deliveryRoutes({ sms_provider: "apprise" })).sms).toBeUndefined();
  const gateway = {
    apprise_api_url: server,
    apprise_sms_url: sealGateway("sms", smsGateway, server),
  };
  const active = await deliveryRoutes(gateway);
  expect(active.sms).toBeTruthy();
  expect((await deliveryRoutes({ ...gateway, apprise_sms_url: "damaged" })).sms).toBeUndefined();
  expect((await deliveryRoutes({ ...gateway, sms_enabled: "false" })).sms).toBeUndefined();
  expect((await deliveryRoutes({ ...gateway, sms_provider: "twilio" })).sms).toBeUndefined();
  expect(supportsDestination(gateway, "sms", "+15550001001")).toBe(true);
  expect(supportsDestination(gateway, "sms", "15550001001")).toBe(false);
  expect(supportsDestination(gateway, "signal", "15550001001")).toBe(false);
});

it("recognizes equivalent environment and database gateways but rejects a different server", async () => {
  vi.stubEnv("APPRISE_API_URL", server);
  vi.stubEnv("APPRISE_SMS_URL", smsGateway);
  const current = await deliveryRoutes({});
  expect(current.sms).toBeTruthy();
  expect(await deliveryRoutes({ apprise_sms_url: sealGateway("sms", smsGateway, server) })).toEqual(
    current
  );
  expect(
    (await deliveryRoutes({ apprise_api_url: "https://different.example.test" })).sms
  ).toBeUndefined();
});

it("keeps the same bot's route on rotation and excludes disabled and shared personal channels", async () => {
  const bot = {
    apprise_api_url: server,
    telegram_server: server,
    telegram_bot_id: "123456789",
    telegram_bot_username: "fixture_bot",
    telegram_bot_token: encryptConfig("123456789:" + "a".repeat(35)),
    push_telegram: "true",
    push_ntfy: "true",
  };
  const active = await deliveryRoutes(bot);
  expect(active.telegram).toBeTruthy();
  expect(active.personal_telegram).toBeTruthy();
  expect(active.ntfy).toBeUndefined();
  expect(
    await deliveryRoutes({
      ...bot,
      telegram_bot_token: encryptConfig("123456789:" + "b".repeat(35)),
    })
  ).toEqual(active);
  expect((await deliveryRoutes({ ...bot, telegram_enabled: "false" })).telegram).toBeUndefined();
  expect(
    (await deliveryRoutes({ ...bot, personal_login: "false" })).personal_telegram
  ).toBeUndefined();
  expect(
    (await deliveryRoutes({ ...bot, apprise_api_url: "https://different.example.test" })).telegram
  ).toBeUndefined();
  const presence = await deliveryRoutes(bot, false);
  expect(Object.keys(presence).sort()).toEqual(Object.keys(active).sort());
  expect(presence).toEqual({ email: "1", telegram: "1", personal_telegram: "1" });
});
