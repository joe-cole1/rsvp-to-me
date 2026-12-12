// #962: the first-administrator setup form may choose the site's default language.
// /setup is unauthenticated, so the choice rides with the LOGIN challenge and is
// saved only by the verification that actually makes the first administrator.
import "@/tests/helpers/english-request-locale";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "@/tests/integration/helpers/db";
import { startAdminSetupAction } from "@/app/actions/auth";
import { createLoginChallenge, verifySignInCode } from "@/lib/auth";
const m = vi.hoisted(() => ({ mail: vi.fn(), session: vi.fn() }));
vi.mock("@/lib/login-delivery", () => ({ enqueueProof: m.mail }));
vi.mock("@/lib/session", () => ({
  writeSessionCookie: m.session,
  revokeUserSessions: vi.fn(),
  sealSession: vi.fn(),
  COOKIE_NAME: "rsvp-session",
  SESSION_TTL: 604800,
}));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: vi.fn() }));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: async () => ({ success: true }) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: vi.fn(), set: vi.fn() }),
  headers: async () => ({ get: vi.fn() }),
}));
const email = "initial@example.test";
const siteLanguage = () =>
  db.systemConfig.findUnique({ where: { key: "default_locale" } }).then((row) => row?.value);
async function requestSetup(locale: unknown) {
  expect(await startAdminSetupAction(email, "First owner", "captcha", locale)).toMatchObject({
    success: true,
  });
  return m.mail.mock.calls.at(-1)![0] as { code: string; record: { flowId: string } };
}
beforeEach(async () => {
  await truncateAll();
  vi.clearAllMocks();
  vi.stubEnv("INITIAL_ADMIN_EMAIL", email);
  vi.stubEnv("TRUSTED_IP_HEADER", "");
});
afterEach(() => vi.unstubAllEnvs());
describe("#962 setup site language", () => {
  it("saves the chosen language only after verified promotion", async () => {
    const code = await requestSetup("es-ES");
    expect(await siteLanguage()).toBeUndefined();
    expect(await verifySignInCode(email, code.code, code.record.flowId)).toBe(true);
    expect((await db.user.findUniqueOrThrow({ where: { email } })).role).toBe("ADMIN");
    expect(await siteLanguage()).toBe("es-ES");
  });
  it("saves nothing when a real administrator appears before proof", async () => {
    const code = await requestSetup("de-DE");
    await db.user.create({ data: { email: "other@example.test", role: "ADMIN" } });
    expect(await verifySignInCode(email, code.code, code.record.flowId)).toBe(false);
    expect(await siteLanguage()).toBeUndefined();
  });
  it("saves nothing for an ineligible address", async () => {
    expect(
      await startAdminSetupAction("someone@example.test", "Intruder", "captcha", "de-DE")
    ).toMatchObject({ success: true });
    expect(m.mail).not.toHaveBeenCalled();
    expect(await siteLanguage()).toBeUndefined();
  });
  it("rejects an unsupported language before issuing a challenge", async () => {
    for (const locale of ["fr-FR", "__proto__", 42]) {
      expect(await startAdminSetupAction(email, "First owner", "captcha", locale)).toMatchObject({
        success: false,
      });
    }
    expect(await db.user.count()).toBe(0);
    expect(m.mail).not.toHaveBeenCalled();
  });
  it("leaves the site default alone when setup has no language choice", async () => {
    const code = await requestSetup(undefined);
    expect(await verifySignInCode(email, code.code, code.record.flowId)).toBe(true);
    expect(await siteLanguage()).toBeUndefined();
  });
  it("never changes the language on a repeat proof after setup completed", async () => {
    const initial = await requestSetup("nl-NL");
    expect(await verifySignInCode(email, initial.code, initial.record.flowId)).toBe(true);
    // A leftover or forged setup intent for the same, now-admin account.
    const replay = (await createLoginChallenge(
      email,
      "/admin",
      JSON.stringify({ registrationName: "Owner", initialAdminSetup: true, siteLocale: "de-DE" })
    ))!;
    expect(await verifySignInCode(email, replay.code, replay.record.flowId!)).toBe(true);
    expect(await siteLanguage()).toBe("nl-NL");
  });
});
