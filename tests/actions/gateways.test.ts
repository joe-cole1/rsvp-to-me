import "@/tests/helpers/english-request-locale";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { configureGateway, previewDelivery, testGateway } from "@/app/actions/gateways";
import { decryptConfigStrict, encryptConfig } from "@/lib/crypto";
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
  expect(await configureGateway(op, preview!.revision)).toEqual({ ok: true });
  expect(fixture.revalidate).toHaveBeenCalledWith("/admin");
  return preview!;
}

it("enforces explicit 3-state SMTP auth mode under lock and blocks incomplete or .env-leaking edits", async () => {
  vi.stubEnv("SMTP_HOST", "env.example.test");
  vi.stubEnv("SMTP_USER", "env-user");
  vi.stubEnv("SMTP_PASS", "env-pass");
  const base = {
    email_provider: "smtp",
    email_from: "sender@example.test",
    smtp_host: "mail.example.test",
    smtp_port: "587",
    smtp_secure: "false",
    smtp_user: "",
    smtp_pass: "",
    cloudflare_account_id: "",
    cloudflare_api_token: "",
  };

  // Explicit anonymous mode saves as anonymous SMTP.
  await save({ type: "email", values: { ...base, smtp_auth_mode: "none" } });
  expect(map).toMatchObject({ smtp_auth_mode: "none", smtp_user: "", smtp_pass: "" });

  // Incomplete pairs (username-only, password-only, masked password after anonymous, credentials with blanks) are rejected.
  for (const invalid of [
    { ...base, smtp_user: "only-user", smtp_pass: "" },
    { ...base, smtp_user: "", smtp_pass: "only-pass" },
    { ...base, smtp_user: "only-user", smtp_pass: mask },
    { ...base, smtp_auth_mode: "credentials", smtp_user: "", smtp_pass: "" },
    { ...base, smtp_auth_mode: "none", smtp_user: "user", smtp_pass: "" },
  ]) {
    expect(await previewDelivery({ type: "email", values: invalid })).toEqual({
      error: "incompleteSmtpAuth",
    });
  }

  // Saving explicit credentials switches mode to "credentials".
  await save({ type: "email", values: { ...base, smtp_user: "db-user", smtp_pass: "db-pass" } });
  expect(map.smtp_auth_mode).toBe("credentials");

  // Host change with masked DB password is rejected until password is re-entered.
  expect(
    await previewDelivery({
      type: "email",
      values: {
        ...base,
        smtp_host: "other.example.test",
        smtp_auth_mode: "credentials",
        smtp_user: "db-user",
        smtp_pass: mask,
      },
    })
  ).toEqual({ error: "reenterSmtpPassword" });

  // Clearing both fields without explicit smtp_auth_mode="none" is rejected after "credentials".
  expect(await previewDelivery({ type: "email", values: base })).toEqual({
    error: "incompleteSmtpAuth",
  });

  // Saving a different primary provider with blank SMTP fields preserves authenticated SMTP fallback.
  await save({
    type: "email",
    values: {
      ...base,
      email_provider: "cloudflare_api",
      smtp_host: "",
      smtp_user: "",
      smtp_pass: "",
      cloudflare_account_id: "a".repeat(32),
      cloudflare_api_token: "cf-token",
    },
  });
  expect(map.smtp_auth_mode).toBe("credentials");
  expect(map.smtp_host).toBe("mail.example.test");
  expect(map.smtp_user).toBe("db-user");
  expect(decryptConfigStrict(map.smtp_pass)).toBe("db-pass");

  // Stale Cloudflare save carrying old hidden SMTP fields ignores SMTP completely and preserves active fallback.
  await save({
    type: "email",
    values: {
      ...base,
      email_provider: "cloudflare_api",
      smtp_host: "stale-fallback.example.test",
      smtp_user: "stale-user",
      smtp_pass: "",
      cloudflare_account_id: "a".repeat(32),
      cloudflare_api_token: mask,
    },
  });
  expect(map.smtp_auth_mode).toBe("credentials");
  expect(map.smtp_host).toBe("mail.example.test");
  expect(map.smtp_user).toBe("db-user");
  expect(decryptConfigStrict(map.smtp_pass)).toBe("db-pass");

  // Explicit anonymous mode transitions back to "none" instead of restoring .env.
  await save({ type: "email", values: { ...base, smtp_auth_mode: "none" } });
  expect(map).toMatchObject({ smtp_auth_mode: "none", smtp_user: "", smtp_pass: "" });
});

it("preserves legacy unmarked .env SMTP authentication on From-address edits and blocks host changes with masked .env password", async () => {
  vi.stubEnv("SMTP_HOST", "env.example.test");
  vi.stubEnv("SMTP_USER", "env-user");
  vi.stubEnv("SMTP_PASS", "env-pass");
  map.email_provider = "smtp";
  map.email_from = "old@example.test";
  map.smtp_host = "env.example.test";
  map.smtp_port = "587";
  map.smtp_secure = "false";
  map.smtp_user = "";
  map.smtp_pass = "";

  // Editing only From address using the displayed legacy form values keeps inherited .env auth without pinning smtp_user.
  await save({
    type: "email",
    values: {
      email_provider: "smtp",
      email_from: "new@example.test",
      smtp_host: "env.example.test",
      smtp_port: "587",
      smtp_secure: "false",
      smtp_auth_mode: "credentials",
      smtp_user: "env-user",
      smtp_pass: mask,
      cloudflare_account_id: "",
      cloudflare_api_token: "",
    },
  });
  expect(map.email_from).toBe("new@example.test");
  expect(map.smtp_auth_mode).toBeUndefined();
  expect(map.smtp_user).toBe("");

  // Inherited .env password must not cross onto a DB host differing from SMTP_HOST.
  map.smtp_host = "custom.example.test";
  expect(
    await previewDelivery({
      type: "email",
      values: {
        email_provider: "smtp",
        email_from: "custom-from@example.test",
        smtp_host: "custom.example.test",
        smtp_port: "587",
        smtp_secure: "false",
        smtp_auth_mode: "credentials",
        smtp_user: "env-user",
        smtp_pass: mask,
        cloudflare_account_id: "",
        cloudflare_api_token: "",
      },
    })
  ).toEqual({ error: "reenterSmtpPassword" });
  map.smtp_host = "env.example.test";

  // Saving a NEW DB password persists smtp_host even when it matches SMTP_HOST.
  delete map.smtp_host;
  await save({
    type: "email",
    values: {
      email_provider: "smtp",
      email_from: "pinned@example.test",
      smtp_host: "env.example.test",
      smtp_port: "587",
      smtp_secure: "false",
      smtp_auth_mode: "credentials",
      smtp_user: "new-db-user",
      smtp_pass: "new-db-pass",
      cloudflare_account_id: "",
      cloudflare_api_token: "",
    },
  });
  expect(map.smtp_host).toBe("env.example.test");
  expect(decryptConfigStrict(map.smtp_pass)).toBe("new-db-pass");
  map.smtp_user = "";
  map.smtp_pass = "";
  delete map.smtp_auth_mode;

  // Host change with masked .env password is rejected.
  expect(
    await previewDelivery({
      type: "email",
      values: {
        email_provider: "smtp",
        email_from: "new@example.test",
        smtp_host: "evil.example.test",
        smtp_port: "587",
        smtp_secure: "false",
        smtp_user: "env-user",
        smtp_pass: mask,
        cloudflare_account_id: "",
        cloudflare_api_token: "",
      },
    })
  ).toEqual({ error: "reenterSmtpPassword" });
  expect(map.smtp_host).toBe("env.example.test");

  // Blank host save cannot silently rebind a configured relay to SMTP_HOST.
  map.smtp_host = "custom.example.test";
  map.smtp_user = "";
  map.smtp_pass = "";
  expect(
    await previewDelivery({
      type: "email",
      values: {
        email_provider: "smtp",
        email_from: "new@example.test",
        smtp_host: "",
        smtp_port: "587",
        smtp_secure: "false",
        smtp_user: "",
        smtp_pass: "",
        cloudflare_account_id: "",
        cloudflare_api_token: "",
      },
    })
  ).toEqual({ error: "reenterSmtpPassword" });
  expect(map.smtp_host).toBe("custom.example.test");

  // Confirming the inherited host pins it with the saved DB password.
  delete map.smtp_host;
  delete map.smtp_auth_mode;
  map.smtp_user = "db-user";
  map.smtp_pass = encryptConfig("db-pass");
  await save({
    type: "email",
    values: {
      email_provider: "smtp",
      email_from: "inherited-host@example.test",
      smtp_host: "env.example.test",
      smtp_port: "587",
      smtp_secure: "false",
      smtp_auth_mode: "credentials",
      smtp_user: "db-user",
      smtp_pass: mask,
      cloudflare_account_id: "",
      cloudflare_api_token: "",
    },
  });
  expect(map.email_from).toBe("inherited-host@example.test");
  expect(map.smtp_host).toBe("env.example.test");
  expect(decryptConfigStrict(map.smtp_pass)).toBe("db-pass");
  // A different host requires a new password even after SMTP_HOST changes.
  expect(
    await previewDelivery({
      type: "email",
      values: {
        email_provider: "smtp",
        email_from: "inherited-host@example.test",
        smtp_host: "other.example.test",
        smtp_port: "587",
        smtp_secure: "false",
        smtp_auth_mode: "credentials",
        smtp_user: "db-user",
        smtp_pass: mask,
        cloudflare_account_id: "",
        cloudflare_api_token: "",
      },
    })
  ).toEqual({ error: "reenterSmtpPassword" });
  vi.stubEnv("SMTP_HOST", "rotated.example.test");
  await save({
    type: "email",
    values: {
      email_provider: "smtp",
      email_from: "pinned-host@example.test",
      smtp_host: "env.example.test",
      smtp_port: "587",
      smtp_secure: "false",
      smtp_auth_mode: "credentials",
      smtp_user: "db-user",
      smtp_pass: mask,
      cloudflare_account_id: "",
      cloudflare_api_token: "",
    },
  });
  expect(map.smtp_host).toBe("env.example.test");
  expect(decryptConfigStrict(map.smtp_pass)).toBe("db-pass");
});

it("locks before reading, scopes saves to the selected provider, and preserves masked secrets", async () => {
  const smtpValues = {
    email_provider: "smtp",
    email_from: "sender@example.test",
    smtp_host: " mail.example.test ",
    smtp_port: "587",
    smtp_secure: "true",
    smtp_user: "sender",
    smtp_pass: "smtp-fixture",
    cloudflare_account_id: "b".repeat(32),
    cloudflare_api_token: "stale-cf-fixture",
  };
  const smtpOp = { type: "email", values: smtpValues };
  const smtpPreview = await save(smtpOp);
  expect(fixture.transaction).toHaveBeenCalledTimes(2);
  expect(tx.$executeRaw).toHaveBeenCalledBefore(tx.session.findFirst);
  expect(tx.session.findFirst).toHaveBeenCalledBefore(tx.systemConfig.findMany);
  expect(map.smtp_host).toBe("mail.example.test");
  expect(map.cloudflare_account_id).toBeUndefined();
  expect(map.cloudflare_api_token).toBeUndefined();
  expect(JSON.stringify(smtpPreview)).not.toContain(smtpValues.smtp_pass);
  expect(decryptConfigStrict(map.smtp_pass)).toBe(smtpValues.smtp_pass);
  tx.systemConfig.upsert.mockClear();
  tx.magicToken.deleteMany.mockClear();
  await save({ ...smtpOp, values: { ...smtpValues, smtp_pass: mask } });
  expect(tx.systemConfig.upsert).not.toHaveBeenCalled();
  expect(tx.magicToken.deleteMany).not.toHaveBeenCalled();

  const cfValues = {
    email_provider: "cloudflare_api",
    email_from: "sender@example.test",
    smtp_host: "stale.example.test",
    smtp_port: "587",
    smtp_secure: "false",
    smtp_user: "stale-user",
    smtp_pass: "",
    cloudflare_account_id: "a".repeat(32),
    cloudflare_api_token: "api-fixture",
  };
  const cfPreview = await save({ type: "email", values: cfValues });
  expect(JSON.stringify(cfPreview)).not.toContain(cfValues.cloudflare_api_token);
  expect(decryptConfigStrict(map.cloudflare_api_token)).toBe(cfValues.cloudflare_api_token);
  expect(map.smtp_host).toBe("mail.example.test");
  expect(map.smtp_user).toBe("sender");

  tx.systemConfig.upsert.mockClear();
  tx.magicToken.deleteMany.mockClear();
  await save({ type: "email", values: { ...cfValues, cloudflare_api_token: mask } });
  expect(tx.systemConfig.upsert).not.toHaveBeenCalled();
  expect(tx.magicToken.deleteMany).not.toHaveBeenCalled();

  // Re-saving SMTP with an older Cloudflare account ID and masked token leaves Cloudflare untouched.
  await save({
    type: "email",
    values: {
      ...smtpValues,
      smtp_pass: mask,
      cloudflare_account_id: "c".repeat(32),
      cloudflare_api_token: mask,
    },
  });
  expect(map.cloudflare_account_id).toBe("a".repeat(32));
  expect(decryptConfigStrict(map.cloudflare_api_token)).toBe(cfValues.cloudflare_api_token);

  // Leading and trailing spaces in SMTP passwords are preserved verbatim on Save.
  await save({
    type: "email",
    values: {
      ...smtpValues,
      smtp_pass: "  spaced pass  ",
    },
  });
  expect(decryptConfigStrict(map.smtp_pass)).toBe("  spaced pass  ");
});

it("blocks blank Cloudflare token saves that change account when CLOUDFLARE_API_TOKEN is set", async () => {
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "a".repeat(32));
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "env-cf-token");
  map.email_provider = "cloudflare_api";
  map.email_from = "sender@example.test";

  const base = {
    email_provider: "cloudflare_api",
    email_from: "sender@example.test",
    smtp_host: "",
    smtp_port: "587",
    smtp_secure: "false",
    smtp_user: "",
    smtp_pass: "",
    cloudflare_account_id: "a".repeat(32),
    cloudflare_api_token: "",
  };

  // Same effective account keeps .env token inheritance without failing.
  await save({ type: "email", values: base });
  expect(map.cloudflare_api_token).toBeUndefined();

  // Changed account with blank token is rejected instead of inheriting .env token for the new account.
  expect(
    await previewDelivery({
      type: "email",
      values: { ...base, cloudflare_account_id: "b".repeat(32), cloudflare_api_token: "" },
    })
  ).toEqual({ error: "reenterCloudflareApiToken" });

  // Same check applies when clearing a stored DB token while .env token exists.
  map.cloudflare_account_id = "a".repeat(32);
  map.cloudflare_api_token = encryptConfig("db-cf-token");
  expect(
    await previewDelivery({
      type: "email",
      values: { ...base, cloudflare_account_id: "b".repeat(32), cloudflare_api_token: "" },
    })
  ).toEqual({ error: "reenterCloudflareApiToken" });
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
  expect(await previewDelivery(personal)).toEqual({ error: "missingConfiguration" });
  await save({ type: "allow", provider: "pushover", enabled: true });
  await save(personal);
  expect(map.personal_login).toBe("true");
  const signal = { type: "login", service: "signal", enabled: true };
  expect(await previewDelivery(signal)).toEqual({ error: "missingConfiguration" });
  await save({ type: "save", channel: "signal", url: "signals://signal.example.test/" + phone });
  await save(signal);
  await save({ type: "enabled", service: "signal", enabled: false });
  expect(map.signal_enabled).toBe("false");
  expect(await previewDelivery(signal)).toEqual({ error: "missingConfiguration" });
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

it("refuses changes when another administrator would lose its only viable method", async () => {
  map.apprise_api_url = server;
  map.apprise_sms_url = sealGateway("sms", smsUrl, server);
  map.sms_provider = "apprise";
  const owner = {
    id: "owner",
    role: "ADMIN",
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
  expect(await configureGateway(disable, preview!.revision)).toEqual({ error: "settingsChanged" });
  const blocked = await previewDelivery(disable);
  expect(blocked?.blocked).toBe(1);
  expect(await configureGateway(disable, blocked!.revision)).toEqual({
    error: "administratorLockout",
  });
  expect(tx.magicToken.deleteMany).not.toHaveBeenCalled();
  expect(tx.systemConfig.upsert).not.toHaveBeenCalled();
  expect(fixture.revalidate).not.toHaveBeenCalled();
});

it("rejects a changed operation, configuration, session or stale administrator right", async () => {
  const preview = await previewDelivery(disable);
  const revision = preview!.revision;
  expect(await configureGateway(disable, "invalid")).toEqual({ error: "settingsChanged" });
  expect(await configureGateway({ ...disable, service: "telegram" }, revision)).toEqual({
    error: "settingsChanged",
  });
  fixture.admin.mockResolvedValueOnce({ ...admin, sessionId: "new-session" });
  expect(await configureGateway(disable, revision)).toEqual({ error: "settingsChanged" });
  expect(fixture.transaction).toHaveBeenCalledOnce();
  map.sms_enabled = "false";
  expect(await configureGateway(disable, revision)).toEqual({ error: "settingsChanged" });
  tx.session.findFirst.mockResolvedValueOnce(null);
  expect(await configureGateway(disable, revision)).toEqual({ error: "saveFailed" });
  fixture.admin.mockResolvedValueOnce({ userId: admin.userId });
  expect(await previewDelivery(disable)).toEqual({ error: "saveFailed" });
  expect(tx.systemConfig.upsert).not.toHaveBeenCalled();
  expect(fixture.revalidate).not.toHaveBeenCalled();
});

it("disallows malformed, incomplete and unrelated settings", async () => {
  for (const [invalid, error] of [
    [null, "saveFailed"],
    [{ type: "sms", value: "custom" }, "saveFailed"],
    [{ ...disable, passkeys_enabled: true }, "saveFailed"],
    [{ type: "enabled", service: "passkeys", enabled: false }, "saveFailed"],
    [{ type: "email", values: { email_provider: "console" } }, "saveFailed"],
    [{ type: "twilio", values: { twilio_account_sid: "fixture" } }, "saveFailed"],
    [{ type: "allow", provider: "unknown", enabled: true }, "saveFailed"],
    [{ type: "save", channel: "sms", url: smsUrl }, "missingServer"],
    [{ type: "origins", value: "not a server" }, "invalidOrigins"],
    [{ type: "apprise", url: "http://public.example.test", auth: "" }, "invalidServer"],
    [{ type: "apprise", url: "", auth: "user:fixture" }, "invalidServer"],
    [{ type: "apprise", url: server, auth: "malformed" }, "invalidCredentials"],
  ])
    expect(await previewDelivery(invalid)).toEqual({ error });
  map.apprise_api_url = server;
  expect(await previewDelivery({ type: "save", channel: "sms", url: "http://x.test" })).toEqual({
    error: "invalidGateway",
  });
  expect(await configureGateway({ type: "other" }, "invalid")).toEqual({ error: "saveFailed" });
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
