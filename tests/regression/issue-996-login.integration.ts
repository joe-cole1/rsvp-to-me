// #996 root causes: unverified mirrors exposed invitations, GET burned paired
// proofs, methods were interchangeable, and resends reset short-window guesses.
import "@/tests/helpers/english-request-locale";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { db, truncateAll } from "@/tests/integration/helpers/db";
import { GET, POST } from "@/app/auth/verify/route";
import { changeMethod } from "@/app/actions/login-methods";
import { getDashboardInvites, availableClaims, claimInvite } from "@/app/actions/event/dashboard";
import { registerHost, requestLogin, verifySignInCode } from "@/lib/auth";
import { digest, budget, config } from "@/lib/login-methods";
import { disable, lockoutCount } from "@/lib/login-controls";
import { applyAuthChange, previewAuthChange } from "@/lib/method-policy";
import { changePush } from "@/lib/notifications/push";
import { sealGateway } from "@/lib/apprise/gateways";
import { encryptConfig } from "@/lib/crypto";
import { performImmediateUserDeletion } from "@/lib/account-deletion";

const m = vi.hoisted(() => ({
  session: null as { userId: string; sessionId: string; role: string } | null,
  send: vi.fn(),
  notice: vi.fn(),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: vi.fn(), set: vi.fn() }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/login-delivery", () => ({ enqueueProof: m.send, enqueue: m.notice }));
vi.mock("@/lib/uploads", () => ({ releaseUpload: vi.fn(), releaseAccountUploads: vi.fn() }));
vi.mock("@/lib/session", () => ({
  SESSION_TTL: 604800,
  COOKIE_NAME: "rsvp-session",
  getSession: async () => m.session,
  writeSessionCookie: async (data: NonNullable<typeof m.session>) => {
    m.session = data;
  },
  sealSession: async () => "sealed",
}));
const email = "legacy@example.test",
  phone = "+15550001001",
  origin = "http://localhost:3000";
afterEach(() => vi.unstubAllEnvs());
beforeEach(async () => {
  await truncateAll();
  vi.clearAllMocks();
  m.session = null;
  vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
  vi.stubEnv("OPEN_REGISTRATION", "true");
  vi.stubEnv("EMAIL_FROM", "ci@example.com");
  vi.stubEnv("SMS_PROVIDER", "apprise");
  vi.stubEnv("APPRISE_API_URL", "http://apprise:8000");
  vi.stubEnv("APPRISE_SMS_URL", "msgbird://" + "a".repeat(25) + "/+15550001000");
  await db.user.create({ data: { id: "owner", email, phone, role: "HOST" } });
});

it("retires cross-channel recovery and profile proofs when a source is paused", async () => {
  await setupApps();
  await login();
  const step = await changeMethod({ service: "signal", value: phone });
  expect(
    (await changeMethod({ flow: step.flow, code: m.send.mock.calls.at(-1)![0].code })).state
  ).toBe("done");
  const cross = await requestLogin(phone, undefined, undefined, {
    source: "signal",
    target: "email",
  });
  expect(cross.challenge?.link).toBeTruthy();
  const change = await changeMethod({ service: "email", value: "future@example.test" });
  expect(change.state).toBe("code");
  const pending = { flow: change.flow, code: m.send.mock.calls.at(-1)![0].code };
  await db.$transaction((tx) => disable(tx, ["signal"]));
  expect(await verifySignInCode(phone, cross.challenge!.code, cross.id)).toBe(false);
  expect((await changeMethod(pending)).state).toBe("error");
  await login("signal", phone, "email");
  expect(m.session?.userId).toBe("owner");
});
it.each([
  [10, 10],
  [0, 100],
])(
  "rejects %i recent or %i consecutive failures even on a fresh flow",
  async (recent, consecutive) => {
    await db.authFailure.create({
      data: {
        key: digest("account", "owner"),
        failures: Array.from({ length: recent }, () => new Date()),
        consecutive,
      },
    });
    const flow = await requestLogin(email);
    expect(await verifySignInCode(email, flow.challenge!.code, flow.id)).toBe(false);
    expect(await db.session.count()).toBe(0);
  }
);
it("includes primary routes selected through Apprise when protecting sole sign-in methods", async () => {
  await login();
  const api = "http://apprise:8000";
  await db.systemConfig.createMany({
    data: [
      { key: "apprise_api_url", value: api },
      {
        key: "apprise_email_url",
        value: sealGateway("email", "mailtos://mail.example.test?mode=starttls", api),
      },
    ],
  });
  await db.systemConfig.create({ data: { key: "email_provider", value: "apprise" } });
  expect((await requestLogin(email)).challenge).toBeTruthy();
  await expect(
    db.$transaction(async (tx) => {
      const before = await config(tx);
      const after = { ...before, apprise_email_url: "" };
      const preview = await previewAuthChange(tx, before, after);
      expect(preview).toMatchObject({ blocked: 0, affected: 1 });
      await tx.user.update({ where: { id: "owner" }, data: { role: "ADMIN" } });
      expect((await previewAuthChange(tx, before, after)).blocked).toBe(1);
      const { revision } = await previewAuthChange(tx, before, after);
      await applyAuthChange(tx, before, after, revision);
    })
  ).rejects.toThrow("Sign-in required");
});
afterEach(() => vi.unstubAllEnvs());
async function login(source = "email", value = email, target = source) {
  const flow = await requestLogin(value, undefined, undefined, { source, target });
  expect(flow.challenge).not.toBeNull();
  expect(await verifySignInCode(value, flow.challenge!.code, flow.id)).toBe(true);
  return flow.challenge!;
}
it.each(["link", "code"])(
  "GET previews preserve the %s credential until confirmed",
  async (kind) => {
    const { challenge, id } = await requestLogin(email);
    const url = challenge!.link;
    const page = await GET(new NextRequest(url));
    expect(page.status).toBe(200);
    expect(await page.text()).not.toContain(email);
    expect(await db.magicToken.count({ where: { used: false } })).toBe(1);
    expect(await db.session.count()).toBe(0);
    const post = () => POST(new NextRequest(url, { method: "POST", headers: { origin } }));
    if (kind === "link") expect((await post()).headers.get("location")).toBe(origin + "/dashboard");
    expect(await verifySignInCode(email, challenge!.code, id)).toBe(kind === "code");
    expect((await post()).headers.get("location")).toContain("invalid-token");
    expect(await db.session.count()).toBe(1);
    expect(await db.signInMethod.count({ where: { verifiedAt: { not: null } } })).toBe(1);
  }
);
it("does not turn notification proof into login or dashboard authority", async () => {
  await db.notificationConnection.create({
    data: { userId: "owner", channel: "sms", destination: phone, verifiedAt: new Date() },
  });
  await login();
  expect((await requestLogin(email, undefined, undefined, { target: "sms" })).challenge).toBeNull();
  expect(await db.signInMethod.count({ where: { verifiedAt: null } })).toBe(1);
  expect((await requestLogin("absent@example.test")).challenge).toBeNull();
  expect(await db.authFlow.count()).toBe(3);
});
it("enforces account and destination rolling caps across resends", async () => {
  for (const key of [digest("account", "owner"), digest("target", budget("sms", phone))]) {
    await db.authFailure.create({
      data: { key, failures: Array.from({ length: 30 }, () => new Date()), consecutive: 30 },
    });
    const proof = await requestLogin(phone);
    expect(await verifySignInCode(phone, proof.challenge!.code, proof.id)).toBe(false);
    await db.authFailure.delete({ where: { key } });
  }
  expect(budget("signal", phone)).toBe(budget("sms", phone));
  expect(await db.session.count()).toBe(0);
});
it("binds identity check and change to one session, rotates it, and retires other proofs", async () => {
  await login();
  const first = m.session!;
  await login();
  const second = m.session!;
  await db.session.update({
    where: { id: second.sessionId },
    data: { authenticatedAt: new Date(Date.now() - 910000) },
  });
  const input = { service: "sms", value: "+15550001234", check: "email", notify: true };
  const identity = await changeMethod(input);
  expect(identity.state).toBe("check");
  const proof = { flow: identity.flow, code: m.send.mock.calls.at(-1)![0].code };
  m.session = first;
  expect((await changeMethod(proof)).state).toBe("error");
  m.session = second;
  const pending = await changeMethod(proof);
  expect(pending.state).toBe("code");
  const stale = await requestLogin(email);
  expect(
    await changeMethod({ flow: pending.flow, code: m.send.mock.calls.at(-1)![0].code })
  ).toEqual({ state: "done" });
  expect(m.session?.sessionId).not.toBe(second.sessionId);
  expect(await db.session.count()).toBe(1);
  expect(
    await db.notificationConnection.count({ where: { destination: input.value, status: "ACTIVE" } })
  ).toBe(1);
  expect(await verifySignInCode(email, stale.challenge!.code, stale.id)).toBe(false);
  expect(m.notice).toHaveBeenCalledTimes(2);
});
async function setupApps() {
  const server = "http://apprise:8000";
  const map = {
    apprise_api_url: server,
    apprise_signal_url: sealGateway("signal", "signals://signal.example.test/+15550009999", server),
    telegram_bot_id: "123456789",
    telegram_bot_username: "test_helper_bot",
    telegram_bot_token: encryptConfig("123456789:" + "A".repeat(35)),
    telegram_server: server,
    push_pushover: "true",
  };
  await db.systemConfig.createMany({
    data: Object.entries(map).map(([key, value]) => ({ key, value })),
  });
}
it.each([
  ["signal", phone],
  ["telegram", "12345678"],
])("registers with only %s, blocks lockout and revokes on deletion", async (service, value) => {
  await setupApps();
  const reg = await registerHost(value, "Owner", "", service);
  expect(reg.challenge?.link).toBe("");
  expect(await verifySignInCode(value, reg.challenge!.code, reg.flowId)).toBe(true);
  const id = m.session!.userId;
  expect(id).not.toBe("owner");
  expect(await db.user.findUnique({ where: { id } })).toMatchObject({
    deletedAt: null,
    email: null,
    phone: null,
    role: "HOST",
  });
  expect(await lockoutCount([service])).toEqual({ administrators: 0, others: 1 });
  await db.user.update({ where: { id }, data: { role: "ADMIN" } });
  expect(await lockoutCount([service])).toEqual({ administrators: 1, others: 0 });
  await expect(db.$transaction((tx) => disable(tx, [service], true))).rejects.toThrow(
    "Sign-in required"
  );
  await login(service, value);
  expect((await changeMethod({ service, remove: true })).state).not.toBe("done");
  await performImmediateUserDeletion(id);
  expect(await db.user.findUnique({ where: { id } })).toMatchObject({
    deletedAt: expect.any(Date),
  });
  expect(await db.signInMethod.count({ where: { userId: id } })).toBe(0);
  expect(await db.session.count({ where: { userId: id } })).toBe(0);
});
it("limits personal login to an active reference and invalidates on generation change", async () => {
  await setupApps();
  await login();
  const row = await db.notificationConnection.create({
    data: {
      userId: "owner",
      channel: "apprise",
      providerKey: "pushover",
      endpointKind: "reviewed_provider",
      destination: encryptConfig(
        JSON.stringify({
          userId: "owner",
          provider: "pushover",
          server: "http://apprise:8000",
          urls: "fixture",
        })
      ),
      verifiedAt: new Date(),
    },
  });
  const step = await changeMethod({ service: "pushover", value: row.id });
  expect(step.state).toBe("code");
  expect(
    (await changeMethod({ flow: step.flow, code: m.send.mock.calls.at(-1)![0].code })).state
  ).toBe("done");
  expect((await changeMethod({ service: "email", remove: true })).state).toBe("last");
  await login("email", email, "pushover");
  await expect(changePush("owner", { action: "remove", id: row.id }, "en-US")).rejects.toThrow();
  expect(await db.notificationConnection.findUnique({ where: { id: row.id } })).toBeTruthy();
  const pending = await requestLogin(email, undefined, undefined, { target: "pushover" });
  await db.notificationConnection.update({
    where: { id: row.id },
    data: { generation: { increment: 1 } },
  });
  expect(await db.session.count()).toBe(0);
  expect(await verifySignInCode(email, pending.challenge!.code, pending.id)).toBe(false);
  expect(await db.signInMethod.count({ where: { service: "pushover", revokedAt: null } })).toBe(0);
});
it("only offers a claim after verification and withholds private event data before claim", async () => {
  await login();
  // A second legacy mirror needs independent proof once the account is activated.
  expect((await requestLogin(phone)).challenge).toBeNull();
  const step = await changeMethod({ service: "sms", value: phone });
  expect(step.state).toBe("code");
  expect(await changeMethod({ flow: step.flow, code: m.send.mock.calls.at(-1)![0].code })).toEqual({
    state: "done",
  });
  await login("sms", phone);
  const host = await db.user.create({ data: { email: "host@example.test" } });
  const event = await db.event.create({
    data: {
      title: "Private",
      slug: "private",
      visibility: "PRIVATE",
      status: "PUBLISHED",
      hostId: host.id,
      startAt: new Date(),
    },
  });
  const rsvp = await db.rSVP.create({
    data: {
      eventId: event.id,
      guestName: "Guest",
      status: "INVITED",
      contacts: { create: { channel: "email", destination: email } },
    },
  });
  expect(await getDashboardInvites()).toEqual([]);
  expect(await availableClaims()).toEqual([rsvp.id]);
  // A second matching invitation arriving between render and POST must
  // prevent a targeted claim, including when it matches a different method.
  const second = await db.rSVP.create({
    data: {
      eventId: event.id,
      guestName: "Other",
      status: "INVITED",
      contacts: { create: { channel: "sms", destination: phone } },
    },
  });
  await claimInvite(rsvp.id);
  expect(await getDashboardInvites()).toEqual([]);
  await db.rSVP.delete({ where: { id: second.id } });
  await claimInvite(rsvp.id);
  expect(await getDashboardInvites()).toMatchObject([{ userRsvpEditToken: rsvp.editToken }]);
});
it("switches delivery without carrying a prior registration or retaining its link", async () => {
  await db.signInMethod.updateMany({
    where: { userId: "owner" },
    data: { verifiedAt: new Date() },
  });
  const first = await requestLogin(email, undefined, JSON.stringify({ registrationName: "Test" }));
  const next = await requestLogin(email, undefined, undefined, {
    target: "sms",
    previous: first.id,
  });
  expect(next.challenge?.record.metadata).toBeNull();
  expect(await verifySignInCode(email, first.challenge!.code, first.id)).toBe(false);
  expect(await verifySignInCode(email, next.challenge!.code, next.id)).toBe(true);
});
