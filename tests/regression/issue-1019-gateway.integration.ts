// Root cause: removal assumed every stored gateway handled sign-in, blocking
// unrelated transports or deleting their pending authentication credentials.
import "@/tests/helpers/english-request-locale";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { configureGateway, impact } from "@/app/actions/gateways";
import { gatewayKey, sealGateway } from "@/lib/apprise/gateways";
import { requestLogin } from "@/lib/auth";
import { lockLoginConfig } from "@/lib/login-controls";
import { db, truncateAll } from "../integration/helpers/db";

vi.mock("@/lib/auth-guards", () => ({ assertAdmin: async () => ({ userId: "admin" }) }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: vi.fn() }) }));

const server = "http://apprise:8000";
const email = "gateway@example.test",
  phone = "+15550001001";
type Primary = "email" | "sms";
const remove = (channel: Primary) => configureGateway({ type: "save", channel, url: "" });
const getSaved = (channel: Primary) =>
  db.systemConfig.findUnique({ where: { key: gatewayKey(channel) } });
const pending = (id: string) => db.magicToken.count({ where: { id, used: false } });
beforeEach(async () => {
  await truncateAll();
  vi.stubEnv("EMAIL_PROVIDER", "apprise");
  await db.systemConfig.create({ data: { key: "apprise_api_url", value: server } });
});
afterEach(() => vi.unstubAllEnvs());

async function fixture(channel: Primary, provider: string | null, backup = false) {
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
      activatedAt: new Date(),
      email: channel === "email" || backup ? email : null,
      phone: channel === "sms" ? phone : null,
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
  ["email", "cloudflare"],
  ["email", "cloudflare_api"],
  ["sms", "twilio"],
] as const)(
  "keeps %s proofs and allows removal when %s handles delivery",
  async (channel, provider) => {
    const id = await fixture(channel, provider);
    expect(await impact(channel, "gateway")).toBe(0);
    expect(await impact(channel)).toBe(1);
    expect(await remove(channel)).toBe(true);
    expect(await getSaved(channel)).toBeNull();
    expect(await pending(id)).toBe(1);
  }
);
it.each(["email", "sms"] as const)(
  "protects the last %s route selected by default",
  async (channel) => {
    const id = await fixture(channel, null);
    expect(await impact(channel, "gateway")).toBe(1);
    expect(await remove(channel)).toBe(false);
    expect(await getSaved(channel)).toBeTruthy();
    expect(await pending(id)).toBe(1);
  }
);
it("rechecks the provider after preview and invalidates only affected proofs", async () => {
  const smsId = await fixture("sms", "twilio", true);
  const emailProof = await requestLogin(email);
  expect(await impact("sms", "gateway")).toBe(0);
  expect(await configureGateway({ type: "sms", value: "apprise" })).toBe(true);
  expect(await remove("sms")).toBe(true);
  expect(await getSaved("sms")).toBeNull();
  expect(await pending(smsId)).toBe(0);
  expect(await pending(emailProof.challenge!.record.id)).toBe(1);
});
it("rejects an outdated zero-impact preview if Apprise is selected before removal", async () => {
  const id = await fixture("sms", "twilio");
  expect(await impact("sms", "gateway")).toBe(0);
  expect(await configureGateway({ type: "sms", value: "apprise" })).toBe(true);
  expect(await remove("sms")).toBe(false);
  expect(await getSaved("sms")).toBeTruthy();
  expect(await pending(id)).toBe(1);
});
it("waits for a concurrent email provider selection before checking the last route", async () => {
  const id = await fixture("email", "smtp");
  let removal: Promise<boolean> | undefined;
  await db.$transaction(async (tx) => {
    await lockLoginConfig(tx);
    await tx.systemConfig.update({ where: { key: "email_provider" }, data: { value: "apprise" } });
    removal = remove("email");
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
  expect(await removal).toBe(false);
  expect(await getSaved("email")).toBeTruthy();
  expect(await pending(id)).toBe(1);
});
