// Root cause (#998 + Phase 5-6 hardening):
// 1. registerHost() pre-provisioned unverified email/sms User rows without checking enabled
//    services or destination validity, and unactivated zero-activity GUEST placeholders blocked
//    admin configuration changes in lostAccess() and squatted signed-in METHOD_CHANGE targets.
// 2. startAdminSetupAction() passed { source: "disabled" } for non-matching emails, skipping
//    AuthFlow creation and creating an enumeration oracle in verifySignInCodeAction().
// 3. prove() committed consumed tokens and cleared failure streaks when applyRegistration failed.
// 4. clearLegacyNotificationConfigAction() deleted the confirmation AuthTransaction before
//    previewAuthChange().blocked ran, destroying valid confirmations on lockout rejection, and
//    testLegacyReplacementAction() did not recheck config revision under lock after test delivery.

import "@/tests/helpers/english-request-locale";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { db, truncateAll } from "@/tests/integration/helpers/db";

const m = vi.hoisted(() => ({
  session: null as { userId: string; sessionId: string; role: string } | null,
  admin: null as { userId: string; sessionId: string } | null,
  send: vi.fn(),
  notice: vi.fn(),
  sendEmailTest: vi.fn(),
  sendSmsTest: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies: async () => ({ get: vi.fn(), set: vi.fn() }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: vi.fn() }));
vi.mock("@/lib/auth-guards", () => ({
  assertAdmin: async () => {
    if (!m.admin) throw new Error("Unauthorized");
    return m.admin;
  },
}));
vi.mock("@/lib/session", () => ({
  SESSION_TTL: 604800,
  COOKIE_NAME: "rsvp-session",
  getSession: async () => m.session,
  writeSessionCookie: async (data: NonNullable<typeof m.session>) => {
    m.session = data;
  },
  sealSession: async () => "sealed",
}));
vi.mock("@/lib/login-delivery", () => ({ enqueueProof: m.send, enqueue: m.notice }));
vi.mock("@/lib/email", async (original) => ({
  ...(await original<typeof import("@/lib/email")>()),
  sendSavedEffectiveEmailTestNoFallback: m.sendEmailTest,
  // The fixture's SMTP host does not exist; /setup checks the service first.
  checkEmailService: async () => "ready",
}));
vi.mock("@/lib/sms", async (original) => ({
  ...(await original<typeof import("@/lib/sms")>()),
  sendSavedEffectiveSmsTestNoFallback: m.sendSmsTest,
}));

import { registerHost, verifySignInCode } from "@/lib/auth";
import { startAdminSetupAction, verifySignInCodeAction } from "@/app/actions/auth";
import { changeMethod } from "@/app/actions/login-methods";
import {
  clearLegacyNotificationConfigAction,
  testLegacyReplacementAction,
} from "@/app/actions/legacy-cleanup";
import { lockoutCount } from "@/lib/login-controls";
import { digest } from "@/lib/login-methods";

describe("Phase 5-6 auth, lockout, and legacy cleanup PostgreSQL integration (#998)", () => {
  beforeEach(async () => {
    await truncateAll();
    vi.clearAllMocks();
    m.session = null;
    m.admin = null;
    m.sendEmailTest.mockResolvedValue({ success: true });
    m.sendSmsTest.mockResolvedValue({ success: true });
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    vi.stubEnv("OPEN_REGISTRATION", "true");
    vi.stubEnv("EMAIL_FROM", "ci@example.com");
    vi.stubEnv("EMAIL_PROVIDER", "smtp");
    vi.stubEnv("SMTP_HOST", "smtp.example.test");
    vi.stubEnv("SMS_PROVIDER", "");
    vi.stubEnv("APPRISE_API_URL", "");
    vi.stubEnv("APPRISE_SMS_URL", "");
    vi.stubEnv("INITIAL_ADMIN_EMAIL", "real-admin@example.test");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuses disabled SMS registration, excludes unverified GUEST placeholders from lockout, and preserves real unactivated HOSTs", async () => {
    // 1. Disabled SMS service must create zero User or AccountLoginIdentity rows.
    const disabledReg = await registerHost("+15550001111", "Attacker", "", "sms");
    expect(disabledReg.challenge).toBeUndefined();
    expect(await db.user.count()).toBe(0);
    expect(await db.accountLoginIdentity.count()).toBe(0);

    // 2. Enabled email registration creates an unactivated GUEST placeholder that must NOT block admin lockouts.
    const placeholderEmail = "placeholder@example.test";
    const reg = await registerHost(placeholderEmail, "Stranger", "", "email");
    expect(reg.challenge).toBeTruthy();
    expect(await db.user.count({ where: { email: placeholderEmail } })).toBe(1);
    expect(await lockoutCount(["email"])).toEqual({ administrators: 0, others: 0 });

    // 3. Real imported unactivated HOST or GUEST with an RSVP must still be counted by lockoutCount.
    await db.user.create({
      data: { id: "imported-host", email: "imported-host@example.test", role: "HOST" },
    });
    expect(await lockoutCount(["email"])).toEqual({ administrators: 0, others: 1 });

    // 4. Signed-in user proving ownership via METHOD_CHANGE reclaims the zero-activity GUEST placeholder.
    const owner = await db.user.create({
      data: {
        id: "real-owner",
        email: "owner-old@example.test",
        role: "HOST",
        activatedAt: new Date(),
      },
    });
    const ownerMethod = await db.signInMethod.findFirstOrThrow({
      where: { userId: owner.id, service: "email" },
    });
    await db.signInMethod.update({
      where: { id: ownerMethod.id },
      data: { verifiedAt: new Date() },
    });
    const sess = await db.session.create({
      data: {
        id: "owner-sess",
        token: "owner-sess",
        userId: owner.id,
        methodId: ownerMethod.id,
        expiresAt: new Date(Date.now() + 600_000),
      },
    });
    m.session = { userId: owner.id, sessionId: sess.id, role: "HOST" };

    const step = await changeMethod({ service: "email", value: placeholderEmail });
    expect(step.state).toBe("code");
    const proofCode = m.send.mock.calls.at(-1)![0].code;
    const done = await changeMethod({ flow: step.flow, code: proofCode });
    expect(done).toEqual({ state: "done" });

    expect(await db.user.findUniqueOrThrow({ where: { id: owner.id } })).toMatchObject({
      email: placeholderEmail,
    });
    const squatter = await db.user.findFirstOrThrow({
      where: { id: { not: owner.id }, deletedAt: { not: null } },
    });
    expect(squatter.email).toBeNull();
  });

  it("creates decoy AuthFlow for non-matching INITIAL_ADMIN_EMAIL and rolls back consumed token when registration fails", async () => {
    const decoyStart = await startAdminSetupAction("not-admin@example.test", "Nobody", null);
    expect(decoyStart.success).toBe(true);
    expect(decoyStart.flowId).toMatch(/^[a-f0-9]{48}$/);
    const decoyFlow = await db.authFlow.findUnique({ where: { id: decoyStart.flowId! } });
    expect(decoyFlow).toMatchObject({ source: "email", tokenId: null });

    // 10 wrong attempts on decoy flow hit the exact same Ui.Login.limit path as a real flow
    for (let i = 0; i < 10; i++) {
      await verifySignInCodeAction("not-admin@example.test", "000000", decoyStart.flowId);
    }
    const eleventh = await verifySignInCodeAction(
      "not-admin@example.test",
      "000000",
      decoyStart.flowId
    );
    expect(eleventh.success).toBe(false);
    if (!eleventh.success) expect(eleventh.error).toContain("Too many");

    // Exhausted invite causes applyRegistration() to return false AFTER consume() -> token must roll back!
    vi.stubEnv("OPEN_REGISTRATION", "false");
    const invite = await db.hostInviteCode.create({
      data: { id: "inv-1", code: "ONCE", uses: 0, maxUses: 1, active: true },
    });
    const reg = await registerHost("invitee@example.test", "Invitee", "ONCE", "email");
    expect(reg.challenge).toBeTruthy();

    // Exhaust invite before verification
    await db.hostInviteCode.update({ where: { id: invite.id }, data: { uses: 1 } });
    const accountFailKey = digest("account", reg.challenge!.record.userId);
    await db.authFailure.create({ data: { key: accountFailKey, consecutive: 7, failures: [] } });

    expect(await verifySignInCode("invitee@example.test", reg.challenge!.code, reg.flowId)).toBe(
      false
    );
    const tokenAfter = await db.magicToken.findUniqueOrThrow({
      where: { id: reg.challenge!.record.id },
    });
    expect(tokenAfter.used).toBe(false);
    const failureAfter = await db.authFailure.findUniqueOrThrow({ where: { key: accountFailKey } });
    expect(failureAfter.consecutive).toBe(7);
  });

  it("enforces PostgreSQL transactional cleanup: rejects concurrent config edits, preserves token on lockout, and deletes legacy keys", async () => {
    const admin = await db.user.create({
      data: { id: "admin-1", email: "admin@example.test", role: "ADMIN", activatedAt: new Date() },
    });
    const adminMethod = await db.signInMethod.findFirstOrThrow({
      where: { userId: admin.id, service: "email" },
    });
    await db.signInMethod.update({
      where: { id: adminMethod.id },
      data: { verifiedAt: new Date() },
    });
    const sess = await db.session.create({
      data: {
        id: "admin-sess",
        token: "admin-sess",
        userId: admin.id,
        methodId: adminMethod.id,
        expiresAt: new Date(Date.now() + 600_000),
      },
    });
    m.admin = { userId: admin.id, sessionId: sess.id };

    await db.systemConfig.createMany({
      data: [
        { key: "email_provider", value: "smtp" },
        { key: "smtp_host", value: "smtp.example.test" },
        { key: "cloudflare_worker_email_url", value: "https://worker.example.test" },
        { key: "cloudflare_worker_api_secret", value: "legacy-secret" },
      ],
    });

    // 1. Concurrent config change during test delivery fails closed before issuing AuthTransaction
    m.sendEmailTest.mockImplementationOnce(async () => {
      await db.systemConfig.upsert({
        where: { key: "smtp_host" },
        update: { value: "smtp2.example.test" },
        create: { key: "smtp_host", value: "smtp2.example.test" },
      });
      return { success: true };
    });
    const toctouRes = await testLegacyReplacementAction({
      channel: "email",
      recipient: "admin@example.test",
    });
    expect(toctouRes.ok).toBe(false);
    expect(await db.authTransaction.count()).toBe(0);

    // 2. Clean test succeeds and persists confirmation AuthTransaction
    const tested = await testLegacyReplacementAction({
      channel: "email",
      recipient: "admin@example.test",
    });
    expect(tested.ok).toBe(true);
    if (!tested.ok) throw new Error(tested.error);
    expect(await db.authTransaction.count()).toBe(1);

    // 3. Clearing works cleanly and removes only retired DB keys
    const cleared = await clearLegacyNotificationConfigAction({
      channel: "email",
      confirmationToken: tested.confirmationToken,
    });
    expect(cleared).toMatchObject({
      ok: true,
      channel: "email",
    });
    if (cleared.ok) {
      expect(new Set(cleared.removedKeys)).toEqual(
        new Set(["cloudflare_worker_api_secret", "cloudflare_worker_email_url"])
      );
    }
    expect(await db.systemConfig.findUnique({ where: { key: "smtp_host" } })).toBeTruthy();
    expect(
      await db.systemConfig.findUnique({ where: { key: "cloudflare_worker_email_url" } })
    ).toBeNull();
    expect(await db.authTransaction.count()).toBe(0);

    // 4. Verify mismatched confirmation token fails closed and preserves pending AuthTransaction
    await db.systemConfig.create({
      data: { key: "cloudflare_worker_email_url", value: "https://worker2.example.test" },
    });
    const retested = await testLegacyReplacementAction({
      channel: "email",
      recipient: "admin@example.test",
    });
    expect(retested.ok).toBe(true);
    const badClear = await clearLegacyNotificationConfigAction({
      channel: "email",
      confirmationToken: `wrong-${randomUUID()}`,
    });
    expect(badClear.ok).toBe(false);
    expect(await db.authTransaction.count()).toBe(1);
    expect(
      await db.systemConfig.findUnique({ where: { key: "cloudflare_worker_email_url" } })
    ).toBeTruthy();
  });

  it("keeps IDENTITY_CHECK unconsumed on destination throttle or eligibility failure and avoids AB-BA deadlock on concurrent placeholder reclaim", async () => {
    const owner = await db.user.create({
      data: {
        id: "atomic-owner",
        email: "atomic-owner@example.test",
        role: "HOST",
        activatedAt: new Date(),
      },
    });
    const ownerMethod = await db.signInMethod.findFirstOrThrow({
      where: { userId: owner.id, service: "email" },
    });
    await db.signInMethod.update({
      where: { id: ownerMethod.id },
      data: { verifiedAt: new Date() },
    });
    const oldSess = await db.session.create({
      data: {
        id: "owner-old-sess",
        token: "owner-old-sess",
        userId: owner.id,
        methodId: ownerMethod.id,
        authenticatedAt: new Date(Date.now() - 3_600_000),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    m.session = { userId: owner.id, sessionId: oldSess.id, role: "HOST" };

    // 1. Exhaust destination "change" quota AFTER IDENTITY_CHECK is issued
    const targetEmail = "atomic-next@example.test";
    const startCheck = await changeMethod({
      service: "email",
      value: targetEmail,
      check: "email",
    });
    expect(startCheck.state).toBe("check");
    const checkProof = m.send.mock.calls.at(-1)![0] as { record: { id: string }; code: string };
    const changeKey = digest("change", `email:${targetEmail}`);
    await db.rateLimit.create({
      data: { key: changeKey, points: 3, expireAt: new Date(Date.now() + 3_600_000) },
    });

    const throttled = await changeMethod({ flow: startCheck.flow!, code: checkProof.code });
    expect(throttled).toEqual({ state: "error" });
    const checkTokenAfterThrottle = await db.magicToken.findUniqueOrThrow({
      where: { id: checkProof.record.id },
    });
    expect(checkTokenAfterThrottle.used).toBe(false);

    // 2. Clear throttle, then simulate email becoming ineligible concurrently: post-consume rollback keeps IDENTITY_CHECK intact
    await db.rateLimit.delete({ where: { key: changeKey } });
    vi.stubEnv("EMAIL_PROVIDER", "disabled");
    const checkFailKey = digest("account", owner.id);
    await db.authFailure.create({ data: { key: checkFailKey, consecutive: 4, failures: [] } });

    const ineligibleRes = await changeMethod({ flow: startCheck.flow!, code: checkProof.code });
    expect(ineligibleRes).toEqual({ state: "error" });
    const checkTokenAfterRollback = await db.magicToken.findUniqueOrThrow({
      where: { id: checkProof.record.id },
    });
    expect(checkTokenAfterRollback.used).toBe(false);
    expect(
      (await db.authFailure.findUniqueOrThrow({ where: { key: checkFailKey } })).consecutive
    ).toBe(4);

    // 3. Re-enable email, verify IDENTITY_CHECK -> METHOD_CHANGE, then race verifySignInCode against changeMethod on the same placeholder
    vi.stubEnv("EMAIL_PROVIDER", "smtp");
    const raceEmail = "race-placeholder@example.test";
    const placeholderReg = await registerHost(raceEmail, "Squatter", "", "email");
    expect(placeholderReg.challenge).toBeTruthy();

    await db.session.update({
      where: { id: oldSess.id },
      data: { authenticatedAt: new Date() },
    });
    const methodChangeStart = await changeMethod({ service: "email", value: raceEmail });
    expect(methodChangeStart.state).toBe("code");
    const changeProof = m.send.mock.calls.at(-1)![0] as { code: string };

    const [signInRes, changeRes] = await Promise.all([
      verifySignInCode(raceEmail, placeholderReg.challenge!.code, placeholderReg.flowId),
      changeMethod({ flow: methodChangeStart.flow!, code: changeProof.code }),
    ]);

    // Exactly one succeeds cleanly and PostgreSQL never raises deadlock (40P01)
    expect([signInRes, changeRes.state === "done"]).toContain(true);
    expect(signInRes && changeRes.state === "done").toBe(false);
  });
});
