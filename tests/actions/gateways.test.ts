import "@/tests/helpers/english-request-locale";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { configureGateway, previewDelivery, testGateway } from "@/app/actions/gateways";
import { decryptConfigStrict } from "@/lib/crypto";
import { gatewayConfig, sealGateway } from "@/lib/apprise/gateways";

// Keep the real policy, credential encryption, route selection and revision
// checks. Only database access, request boundaries and the network are faked.
const fixture = vi.hoisted(() => {
  const map: Record<string, string> = {};
  const tx = {
    $executeRaw: vi.fn(),
    session: { findFirst: vi.fn() },
    user: { findMany: vi.fn() },
    systemConfig: {
      findMany: vi.fn(async () => Object.entries(map).map(([key, value]) => ({ key, value }))),
      upsert: vi.fn(async ({ create }: { create: { key: string; value: string } }) => {
        map[create.key] = create.value;
      }),
      deleteMany: vi.fn(async ({ where }: { where: { key: { in: string[] } } }) => {
        for (const key of where.key.in) delete map[key];
      }),
    },
    magicToken: { deleteMany: vi.fn() },
  };
  return {
    tx,
    map,
    admin: vi.fn(),
    revalidate: vi.fn(),
    send: vi.fn(),
    limit: vi.fn(),
    transaction: vi.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx)),
  };
});
vi.mock("@/lib/db", () => ({ db: { $transaction: fixture.transaction } }));
vi.mock("@/lib/auth-guards", () => ({ assertAdmin: fixture.admin }));
vi.mock("next/cache", () => ({ revalidatePath: fixture.revalidate }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: fixture.limit }));
vi.mock("@/lib/apprise/gateways", async (original) => ({
  ...(await original<typeof import("@/lib/apprise/gateways")>()),
  sendGateway: fixture.send,
}));

vi.mock("@/lib/config", () => ({ getFreshSystemConfigMap: async () => ({ ...fixture.map }) }));
vi.mock("@/lib/apprise/transport", () => ({
  checkAppriseStatus: async () => ({ ok: false, error: "unreachable" }),
}));
const { map, tx } = fixture;
const server = "http://apprise:8000";
const phone = "+15550001001";
const mask = "••••••••";
const smsUrl = "msgbird://" + "a".repeat(25) + "/" + phone;
const disable = { type: "enabled", service: "sms", enabled: false };
const admin = { userId: "admin", sessionId: "session" };

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(map)) delete map[key];
  for (const key of [
    "APPRISE_API_URL",
    "APPRISE_API_AUTH",
    "APPRISE_SMS_URL",
    "APPRISE_EMAIL_URL",
    "SMTP_HOST",
    "SMTP_USER",
    "SMTP_PASS",
    "EMAIL_PROVIDER",
    "CLOUDFLARE_WORKER_EMAIL_URL",
    "CLOUDFLARE_WORKER_API_SECRET",
    "CLOUDFLARE_ACCOUNT_ID",
    "CLOUDFLARE_API_TOKEN",
  ])
    vi.stubEnv(key, "");
  vi.stubEnv("ENCRYPTION_KEY", "gateway-test-fixture");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://login.example.test");
  vi.stubEnv("TWILIO_ACCOUNT_SID", "fixture");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "fixture");
  vi.stubEnv("TWILIO_PHONE_NUMBER", phone);
  fixture.admin.mockResolvedValue(admin);
  tx.session.findFirst.mockResolvedValue({ id: admin.sessionId });
  tx.user.findMany.mockResolvedValue([]);
  fixture.limit.mockResolvedValue({ success: true });
  fixture.send.mockResolvedValue({ status: "accepted" });
});
afterEach(() => vi.unstubAllEnvs());

async function save(op: object) {
  const preview = await previewDelivery(op);
  expect(preview?.blocked).toBe(0);
  expect(await configureGateway(op, preview!.revision)).toBe(true);
  expect(fixture.revalidate).toHaveBeenCalledWith("/admin");
  return preview!;
}

it("locks before reading and saves an entire email form, preserving masked secrets", async () => {
  const values = {
    email_provider: "smtp",
    email_from: "sender@example.test",
    smtp_host: " mail.example.test ",
    smtp_port: "587",
    smtp_secure: "true",
    smtp_user: "sender",
    smtp_pass: "smtp-fixture",
    cloudflare_account_id: "a".repeat(32),
    cloudflare_api_token: "api-fixture",
  };
  const op = { type: "email", values };
  const preview = await save(op);
  expect(fixture.transaction).toHaveBeenCalledTimes(2);
  expect(tx.$executeRaw).toHaveBeenCalledBefore(tx.session.findFirst);
  expect(tx.session.findFirst).toHaveBeenCalledBefore(tx.systemConfig.findMany);
  expect(map.smtp_host).toBe("mail.example.test");
  const masked = { ...values };
  for (const key of ["smtp_pass", "cloudflare_api_token"] as const) {
    expect(JSON.stringify(preview)).not.toContain(values[key]);
    expect(decryptConfigStrict(map[key])).toBe(values[key]);
    masked[key] = mask;
  }
  tx.systemConfig.upsert.mockClear();
  tx.magicToken.deleteMany.mockClear();
  await save({ ...op, values: masked });
  expect(tx.systemConfig.upsert).not.toHaveBeenCalled();
  expect(tx.magicToken.deleteMany).not.toHaveBeenCalled();
});

it("changes the selected SMS provider and retires only its affected proofs", async () => {
  map.apprise_api_url = server;
  map.sms_provider = "twilio";
  const gateway = { type: "save", channel: "sms", url: smsUrl };
  expect((await save(gateway)).smsProvider).toBe("retired");
  expect((await gatewayConfig("sms", map))?.raw).toBe(smsUrl);
  expect(tx.magicToken.deleteMany).not.toHaveBeenCalled();
  expect((await save({ type: "sms", value: "apprise" })).smsProvider).toBe("apprise");
  expect(tx.magicToken.deleteMany).not.toHaveBeenCalled();
  const replacementSmsUrl = "msgbird://" + "b".repeat(25) + "/" + phone;
  await save({ ...gateway, url: replacementSmsUrl });
  expect(tx.magicToken.deleteMany).toHaveBeenCalledWith({
    where: { channel: { in: ["sms"] }, used: false },
  });
  tx.magicToken.deleteMany.mockClear();
  await save({ ...gateway, url: "" });
  expect(map.apprise_sms_url).toBeUndefined();
  expect(tx.magicToken.deleteMany).toHaveBeenCalledOnce();
});

it("enables login only once a private personal channel or the selected gateway is usable", async () => {
  map.apprise_api_url = server;
  const personal = { type: "login", service: "personal", enabled: true };
  await save({ ...personal, enabled: false });
  await save({ type: "allow", provider: "ntfy", enabled: true });
  expect(await previewDelivery(personal)).toBeNull();
  await save({ type: "allow", provider: "pushover", enabled: true });
  await save(personal);
  expect(map.personal_login).toBe("true");
  const signal = { type: "login", service: "signal", enabled: true };
  expect(await previewDelivery(signal)).toBeNull();
  await save({ type: "save", channel: "signal", url: "signals://signal.example.test/" + phone });
  await save(signal);
  await save({ type: "enabled", service: "signal", enabled: false });
  expect(map.signal_enabled).toBe("false");
  expect(await previewDelivery(signal)).toBeNull();
});

it("binds Basic Auth to its inherited server and clears it on replacement", async () => {
  vi.stubEnv("APPRISE_API_URL", server);
  const op = { type: "apprise", url: "", auth: "user:fixture" };
  expect((await save(op)).server).toEqual({
    sources: { apprise_api_url_source: "environment", apprise_api_auth_source: "database" },
    url: server,
    hasAuth: true,
    credentialsCleared: false,
  });
  expect(map.apprise_api_url).toBeUndefined();
  expect(map.apprise_api_auth_url).toBe(server);
  const saved = map.apprise_api_auth;
  expect(decryptConfigStrict(saved)).toBe(op.auth);
  await save({ ...op, url: server + "/", auth: mask });
  expect(map.apprise_api_auth).toBe(saved);
  const other = "https://other.example.test";
  const changed = await save({ ...op, url: other + "/", auth: mask });
  expect(changed.server).toEqual({
    sources: { apprise_api_url_source: "database", apprise_api_auth_source: "none" },
    url: other,
    hasAuth: false,
    credentialsCleared: true,
  });
  expect(map).toEqual({ apprise_api_url: other });
  vi.stubEnv("APPRISE_API_URL", "");
  expect((await save({ ...op, auth: "" })).server?.url).toBe("");
  expect(map).toEqual({});
});

it("refuses changes when another account would lose its only viable method", async () => {
  map.apprise_api_url = server;
  map.apprise_sms_url = sealGateway("sms", smsUrl, server);
  map.sms_provider = "apprise";
  const owner = {
    id: "owner",
    email: null,
    phone,
    activatedAt: new Date(),
    methods: [
      {
        kind: "delivery",
        service: "sms",
        verifiedAt: new Date(),
        delivery: { channel: "sms", destination: phone },
      },
    ],
  };
  const passkey = {
    kind: "passkey",
    service: "passkey",
    verifiedAt: new Date(),
    passkey: { rpId: "login.example.test" },
  };
  tx.user.findMany.mockResolvedValue([{ ...owner, methods: [...owner.methods, passkey] }]);
  const preview = await previewDelivery(disable);
  expect(preview?.blocked).toBe(0);
  tx.user.findMany.mockResolvedValue([owner]);
  expect(await configureGateway(disable, preview!.revision)).toBe(false);
  const blocked = await previewDelivery(disable);
  expect(blocked?.blocked).toBe(1);
  expect(await configureGateway(disable, blocked!.revision)).toBe(false);
  expect(tx.magicToken.deleteMany).not.toHaveBeenCalled();
  expect(tx.systemConfig.upsert).not.toHaveBeenCalled();
  expect(fixture.revalidate).not.toHaveBeenCalled();
});

it("rejects a changed operation, configuration, session or stale administrator right", async () => {
  const preview = await previewDelivery(disable);
  const revision = preview!.revision;
  expect(await configureGateway(disable, "invalid")).toBe(false);
  expect(await configureGateway({ ...disable, service: "telegram" }, revision)).toBe(false);
  fixture.admin.mockResolvedValueOnce({ ...admin, sessionId: "new-session" });
  expect(await configureGateway(disable, revision)).toBe(false);
  expect(fixture.transaction).toHaveBeenCalledOnce();
  map.sms_enabled = "false";
  expect(await configureGateway(disable, revision)).toBe(false);
  tx.session.findFirst.mockResolvedValueOnce(null);
  expect(await configureGateway(disable, revision)).toBe(false);
  fixture.admin.mockResolvedValueOnce({ userId: admin.userId });
  expect(await previewDelivery(disable)).toBeNull();
  expect(tx.systemConfig.upsert).not.toHaveBeenCalled();
  expect(fixture.revalidate).not.toHaveBeenCalled();
});

it("disallows malformed, incomplete and unrelated settings", async () => {
  for (const invalid of [
    null,
    { type: "sms", value: "custom" },
    { ...disable, oidc_google_enabled: true },
    { type: "enabled", service: "passkeys", enabled: false },
    { type: "email", values: { email_provider: "console" } },
    { type: "twilio", values: { twilio_account_sid: "fixture" } },
    { type: "allow", provider: "unknown", enabled: true },
    { type: "save", channel: "sms", url: smsUrl },
    { type: "apprise", url: "http://public.example.test", auth: "" },
    { type: "apprise", url: "", auth: "user:fixture" },
    { type: "apprise", url: server, auth: "malformed" },
  ])
    expect(await previewDelivery(invalid)).toBeNull();
  expect(await configureGateway({ type: "other" }, "invalid")).toBe(false);
  expect(tx.systemConfig.upsert).not.toHaveBeenCalled();
  expect(fixture.revalidate).not.toHaveBeenCalled();
});

it("limits test messages to valid recipients, saved gateways and accepted deliveries", async () => {
  const op = { channel: "signal", to: phone };
  expect(await testGateway({ ...op, to: "invalid" })).toBe(false);
  expect(await testGateway({ ...op, channel: "email" })).toBe(false);
  expect(await testGateway({ ...op, url: "unreviewed" })).toBe(false);
  expect(fixture.limit).not.toHaveBeenCalled();
  fixture.limit.mockResolvedValueOnce({ success: false });
  expect(await testGateway(op)).toBe(false);
  expect(fixture.send).not.toHaveBeenCalled();
  expect(await testGateway(op)).toBe(true);
  const [request] = fixture.send.mock.calls[0];
  expect(request).toMatchObject({ ...op, category: "admin_test", body: expect.any(String) });
  expect(await request.authorize()).toBe(true);
  fixture.send.mockResolvedValueOnce({ status: "uncertain" });
  expect(await testGateway(op)).toBe(false);
  expect(fixture.transaction).not.toHaveBeenCalled();
});

it("normalizes exact HTTPS origins on save and preserves unrelated settings", async () => {
  map.push_ntfys = "true";
  await save({ type: "origins", value: "https://Notify.example:443 https://notify.example" });
  expect(map.apprise_trusted_origins).toBe("https://notify.example");
  await save({ type: "origins", value: "" });
  expect(map.apprise_trusted_origins).toBe("");
  expect(map.push_ntfys).toBe("true");
});
