// Root cause: removal assumed every stored gateway handled sign-in, blocking
// unrelated transports or deleting their pending authentication credentials.
import "@/tests/helpers/english-request-locale";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";
import { configureGateway, previewDelivery } from "@/app/actions/gateways";
import { gatewayKey, sealGateway } from "@/lib/apprise/gateways";
import { requestLogin } from "@/lib/auth";
import { decryptConfigStrict } from "@/lib/crypto";
import { lockLoginConfig, lockoutCount } from "@/lib/login-controls";
import { db, truncateAll } from "../integration/helpers/db";

vi.mock("@/lib/auth-guards", () => ({
  assertAdmin: async () => ({ userId: "admin", sessionId: "admin-session" }),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: vi.fn() }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const server = "http://apprise:8000";
const email = "gateway@example.test",
  phone = "+15550001001";
type Primary = "email" | "sms";
const removal = (channel: Primary) => ({ type: "save", channel, url: "" });
async function save(op: object) {
  const preview = await previewDelivery(op);
  expect(preview).toBeTruthy();
  return (await configureGateway(op, preview!.revision)).ok === true;
}
const remove = (channel: Primary) => save(removal(channel));
const getSaved = (channel: Primary) =>
  db.systemConfig.findUnique({ where: { key: gatewayKey(channel) } });
const pending = (id: string) => db.magicToken.count({ where: { id, used: false } });
beforeEach(async () => {
  vi.mocked(revalidatePath).mockClear();
  await truncateAll();
  for (const key of [
    "APPRISE_API_URL",
    "APPRISE_API_AUTH",
    "APPRISE_SMS_URL",
    "APPRISE_EMAIL_URL",
    "SMTP_USER",
    "SMTP_PASS",
    "TWILIO_ACCOUNT_SID",
    "TWILIO_AUTH_TOKEN",
    "TWILIO_PHONE_NUMBER",
    "CLOUDFLARE_WORKER_EMAIL_URL",
    "CLOUDFLARE_WORKER_API_SECRET",
  ])
    vi.stubEnv(key, "");
  vi.stubEnv("SMS_PROVIDER", "apprise");
  vi.stubEnv("EMAIL_PROVIDER", "apprise");
  vi.stubEnv("EMAIL_FROM", "ci@example.com");
  vi.stubEnv("SMTP_HOST", "smtp.example.test");
  vi.stubEnv("SMTP_PORT", "587");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "a".repeat(32));
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "fixture");
  await db.user.create({ data: { id: "admin", role: "ADMIN", activatedAt: new Date() } });
  await db.session.create({
    data: {
      id: "admin-session",
      userId: "admin",
      token: "fixture",
      expiresAt: new Date(Date.now() + 60000),
    },
  });
  await db.systemConfig.create({ data: { key: "apprise_api_url", value: server } });
});
afterEach(() => vi.unstubAllEnvs());

it("keeps the server inherited and binds masked credentials to the effective URL", async () => {
  await db.systemConfig.delete({ where: { key: "apprise_api_url" } });
  vi.stubEnv("APPRISE_API_URL", server + "/");
  const get = (key: string) => db.systemConfig.findUnique({ where: { key } });
  const settings = { type: "apprise", url: "", auth: "user:fixture" };
  expect(await save(settings)).toBe(true);
  expect(await get("apprise_api_url")).toBeNull();
  const encrypted = (await get("apprise_api_auth"))!.value;
  expect(decryptConfigStrict(encrypted)).toBe(settings.auth);
  expect((await get("apprise_api_auth_url"))?.value).toBe(server);
  const masked = { ...settings, auth: "••••••••" };
  for (const url of ["", server, server + "/"]) {
    const op = { ...masked, url };
    const preview = await previewDelivery(op);
    expect(preview?.server).toEqual({
      url: server,
      sources: { apprise_api_url_source: "environment", apprise_api_auth_source: "database" },
      hasAuth: true,
      credentialsCleared: false,
    });
    expect(await configureGateway(op, preview!.revision)).toEqual({ ok: true });
    expect(await get("apprise_api_url")).toBeNull();
    expect((await get("apprise_api_auth"))?.value).toBe(encrypted);
  }
  expect(revalidatePath).toHaveBeenCalledWith("/admin");
  const change = { ...masked, url: "https://other.example.test/" };
  const preview = await previewDelivery(change);
  expect(preview?.server).toEqual({
    url: "https://other.example.test",
    sources: { apprise_api_url_source: "database", apprise_api_auth_source: "none" },
    hasAuth: false,
    credentialsCleared: true,
  });
  expect(await configureGateway(change, preview!.revision)).toEqual({ ok: true });
  expect((await get("apprise_api_url"))?.value).toBe("https://other.example.test");
  expect(await get("apprise_api_auth")).toBeNull();
  expect(await get("apprise_api_auth_url")).toBeNull();
});

it("rejects a stale inherited server and invalid Apprise input before any write", async () => {
  const inherited = { type: "apprise", url: "", auth: "user:fixture" };
  vi.stubEnv("APPRISE_API_URL", "https://first.example.test");
  const preview = await previewDelivery(inherited);
  expect(preview?.server?.url).toBe("https://first.example.test");
  vi.stubEnv("APPRISE_API_URL", "https://second.example.test");
  expect(await configureGateway(inherited, preview!.revision)).toHaveProperty("error");
  vi.stubEnv("APPRISE_API_URL", "");
  for (const [url, auth] of [
    ["http://public.example.test", ""],
    ["https://example.test/?key=invalid", ""],
    [server, "missing-colon"],
    [server, "user:invalid\nheader"],
    ["", "user:fixture"],
  ]) {
    expect(await previewDelivery({ type: "apprise", url, auth })).toEqual({
      error: url === server ? "invalidCredentials" : "invalidServer",
    });
  }
  expect(revalidatePath).not.toHaveBeenCalled();
  expect(await db.systemConfig.findMany()).toEqual([
    expect.objectContaining({ key: "apprise_api_url", value: server }),
  ]);
});

async function fixture(channel: Primary, provider: string | null, backup = false) {
  if (backup) {
    if (channel === "sms") {
      await db.systemConfig.create({ data: { key: "email_provider", value: "smtp" } });
    } else {
      await db.systemConfig.create({
        data: {
          key: "apprise_signal_url",
          value: sealGateway("signal", "signals://signal.example.test/" + phone, server),
        },
      });
    }
  }
  const url =
    channel === "email"
      ? "mailtos://smtp.example.test:587?mode=starttls"
      : "msgbird://" + "a".repeat(25) + "/" + phone;
  await db.systemConfig.create({
    data: { key: gatewayKey(channel), value: sealGateway(channel, url, server) },
  });
  if (provider)
    await db.systemConfig.create({ data: { key: channel + "_provider", value: provider } });
  await db.user.create({
    data: {
      id: "owner",
      role: "ADMIN",
      activatedAt: new Date(),
      email: channel === "email" || (backup && channel === "sms") ? email : null,
      phone: channel === "sms" || (backup && channel === "email") ? phone : null,
    },
  });
  await db.signInMethod.updateMany({
    where: { userId: "owner" },
    data: { verifiedAt: new Date() },
  });
  const { challenge } = await requestLogin(channel === "email" ? email : phone);
  expect(challenge).toBeTruthy();
  return challenge!.record.id;
}

it.each([
  ["email", "smtp"],
  ["email", "cloudflare_api"],
] as const)(
  "keeps %s proofs and allows removal when %s handles delivery",
  async (channel, provider) => {
    const id = await fixture(channel, provider);
    expect((await previewDelivery(removal(channel)))?.blocked).toBe(0);
    expect(await lockoutCount([channel])).toEqual({ administrators: 1, others: 0 });
    expect(await remove(channel)).toBe(true);
    expect(await getSaved(channel)).toBeNull();
    expect(await pending(id)).toBe(1);
  }
);
it.each(["email", "sms"] as const)(
  "protects the last %s route selected by default",
  async (channel) => {
    if (channel === "sms") vi.stubEnv("SMS_PROVIDER", "");
    const id = await fixture(channel, null);
    expect((await previewDelivery(removal(channel)))?.blocked).toBe(1);
    expect(await remove(channel)).toBe(false);
    expect(await getSaved(channel)).toBeTruthy();
    expect(await pending(id)).toBe(1);
  }
);
it("clears both stored authentication keys only after explicit removal or a server change", async () => {
  const op = { type: "apprise", url: server, auth: "user:fixture" };
  for (const url of [server, "https://other.example.test"]) {
    expect(await save(op)).toBe(true);
    const change = { type: "apprise", url, auth: "" };
    const preview = await previewDelivery(change);
    expect(preview?.server).toEqual({
      url,
      sources: { apprise_api_url_source: "database", apprise_api_auth_source: "none" },
      hasAuth: false,
      credentialsCleared: true,
    });
    expect(await configureGateway(change, preview!.revision)).toEqual({ ok: true });
    expect(
      await db.systemConfig.count({ where: { key: { startsWith: "apprise_api_auth" } } })
    ).toBe(0);
  }
});
it("blocks server removal and replacement for a sole-method account", async () => {
  const id = await fixture("email", "apprise");
  for (const url of ["", "https://apprise.example.test"]) {
    const op = { type: "apprise", url, auth: "" };
    const preview = await previewDelivery(op);
    expect(preview?.blocked).toBe(1);
    expect(await configureGateway(op, preview!.revision)).toHaveProperty("error");
  }
  expect(await pending(id)).toBe(1);
  expect(revalidatePath).not.toHaveBeenCalled();
});
it("binds the entire SMTP form to the preview and rolls back blocked changes", async () => {
  const id = await fixture("email", "smtp");
  const values = {
    email_provider: "smtp",
    email_from: "sender@example.test",
    smtp_host: "mail.example.test",
    smtp_port: "587",
    smtp_secure: "false",
    smtp_user: "fixture",
    smtp_pass: "fixture",
    cloudflare_account_id: "",
    cloudflare_api_token: "",
  };
  const op = { type: "email", values };
  const preview = await previewDelivery(op);
  expect(preview?.blocked).toBe(0);
  expect(
    await configureGateway(
      { ...op, values: { ...values, smtp_pass: "changed" } },
      preview!.revision
    )
  ).toHaveProperty("error");
  expect(await db.systemConfig.count({ where: { key: { startsWith: "smtp_" } } })).toBe(0);
  expect(await pending(id)).toBe(1);
  expect(await configureGateway(op, preview!.revision)).toEqual({ ok: true });
  expect(await pending(id)).toBe(0);
  const secret = await db.systemConfig.findUniqueOrThrow({ where: { key: "smtp_pass" } });
  expect(decryptConfigStrict(secret.value)).toBe(values.smtp_pass);
  expect(
    await previewDelivery({
      ...op,
      values: { ...values, smtp_pass: "", smtp_host: "updated.example.test" },
    })
  ).toEqual({ error: "incompleteSmtpAuth" });
  expect(
    await save({
      ...op,
      values: { ...values, smtp_port: "99999", smtp_host: "updated.example.test" },
    })
  ).toBe(false);
  expect((await db.systemConfig.findUniqueOrThrow({ where: { key: "smtp_host" } })).value).toBe(
    values.smtp_host
  );
});
it("preserves SMS proofs on inactive Signal updates and rejects an expired administrator", async () => {
  const id = await fixture("sms", "apprise");
  const op = {
    type: "save",
    channel: "signal",
    url: "signals://signal.example.test/" + phone,
  };
  expect(await save(op)).toBe(true);
  expect(await pending(id)).toBe(1);
  const change = { type: "sms", value: "apprise" };
  const preview = await previewDelivery(change);
  expect(preview?.blocked).toBe(0);
  await db.session.delete({ where: { id: "admin-session" } });
  expect(await configureGateway(change, preview!.revision)).toHaveProperty("error");
  expect(await pending(id)).toBe(1);
});
it("rechecks the provider after preview and invalidates only affected proofs", async () => {
  const emailId = await fixture("email", "smtp", true);
  const smsProof = await requestLogin(phone);
  expect(
    await save({ type: "save", channel: "sms", url: "msgbird://" + "a".repeat(25) + "/" + phone })
  ).toBe(true);
  const preview = await previewDelivery(removal("email"));
  expect(preview?.blocked).toBe(0);
  await db.systemConfig.upsert({
    where: { key: "email_provider" },
    create: { key: "email_provider", value: "apprise" },
    update: { value: "apprise" },
  });
  const current = await requestLogin(email);
  expect(await configureGateway(removal("email"), preview!.revision)).toHaveProperty("error");
  expect(await pending(current.challenge!.record.id)).toBe(1);
  expect(
    await db.systemConfig.update({ where: { key: "email_provider" }, data: { value: "smtp" } })
  ).toBeTruthy();
  expect(await remove("email")).toBe(true);
  expect(await getSaved("email")).toBeNull();
  expect(await pending(current.challenge!.record.id)).toBe(1);
  expect(await pending(emailId)).toBe(0);
  expect(await pending(smsProof.challenge?.record.id ?? "missing")).toBe(0);
});
it("rejects an outdated zero-impact preview if Apprise email is selected before removal", async () => {
  const id = await fixture("email", "smtp");
  const preview = await previewDelivery(removal("email"));
  expect(preview?.blocked).toBe(0);
  await db.systemConfig.upsert({
    where: { key: "email_provider" },
    create: { key: "email_provider", value: "apprise" },
    update: { value: "apprise" },
  });
  const current = await requestLogin(email);
  expect(await configureGateway(removal("email"), preview!.revision)).toHaveProperty("error");
  expect(await pending(current.challenge!.record.id)).toBe(1);
  expect(await remove("email")).toBe(false);
  expect(await getSaved("email")).toBeTruthy();
  expect(await pending(id)).toBe(0);
  expect(await pending(current.challenge!.record.id)).toBe(1);
});
it("waits for a concurrent email provider selection before checking the last route", async () => {
  const id = await fixture("email", "smtp");
  const op = removal("email");
  const preview = await previewDelivery(op);
  expect(preview?.blocked).toBe(0);
  let result: ReturnType<typeof configureGateway> | undefined;
  await db.$transaction(async (tx) => {
    await lockLoginConfig(tx);
    await tx.systemConfig.update({ where: { key: "email_provider" }, data: { value: "apprise" } });
    result = configureGateway(op, preview!.revision);
    // Wait for the competing transaction to reach this lock before committing.
    await vi.waitFor(
      async () => {
        const [result] = await tx.$queryRaw<{ blocked: boolean }[]>`
        SELECT EXISTS(SELECT 1 FROM pg_locks
          WHERE locktype = 'advisory' AND NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS blocked`;
        expect(result.blocked).toBe(true);
      },
      { timeout: 2500 }
    );
  });
  expect(await result).toEqual({ error: "settingsChanged" });
  expect(await getSaved("email")).toBeTruthy();
  expect(await pending(id)).toBe(1);
});
