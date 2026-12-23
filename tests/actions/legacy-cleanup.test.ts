import "@/tests/helpers/english-request-locale";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearLegacyNotificationConfigAction,
  getLegacyNotificationStatusAction,
  testLegacyReplacementAction,
} from "@/app/actions/legacy-cleanup";
import { encryptConfig } from "@/lib/crypto";
import {
  effectiveConfigRevision,
  legacyCleanupBindingDigest,
  legacyKeyStateDigest,
} from "@/lib/legacy-notification-config";

const fx = vi.hoisted(() => {
  const map: Record<string, string> = {};
  const authTx: Array<Record<string, unknown>> = [];
  let deletedKeys: string[] = [];
  const tx = {
    $executeRaw: vi.fn(),
    session: { findFirst: vi.fn() },
    systemConfig: {
      findMany: vi.fn(async () => Object.entries(map).map(([key, value]) => ({ key, value }))),
      deleteMany: vi.fn(async ({ where }: { where: { key: { in: string[] } } }) => {
        deletedKeys = [...where.key.in];
        for (const key of where.key.in) delete map[key];
        return { count: deletedKeys.length };
      }),
    },
    authTransaction: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        return (
          authTx.find(
            (row) =>
              row.id === where.id &&
              row.purpose === where.purpose &&
              row.userId === where.userId &&
              row.sessionId === where.sessionId &&
              (row.expiresAt as Date) > new Date()
          ) ?? null
        );
      }),
      deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        let count = 0;
        for (let i = authTx.length - 1; i >= 0; i--) {
          const row = authTx[i];
          const matchesId = !where.id || row.id === where.id;
          if (
            matchesId &&
            row.userId === where.userId &&
            row.sessionId === where.sessionId &&
            row.purpose === where.purpose
          ) {
            authTx.splice(i, 1);
            count++;
          }
        }
        return { count };
      }),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        authTx.push(data);
        return data;
      }),
    },
    user: { update: vi.fn(), create: vi.fn() },
    contact: { create: vi.fn(), update: vi.fn() },
    signInMethod: { create: vi.fn(), update: vi.fn() },
    getDeletedKeys: () => deletedKeys,
  };
  return {
    map,
    authTx,
    tx,
    admin: vi.fn(),
    rateLimit: vi.fn(),
    revalidate: vi.fn(),
    sendEmailTest: vi.fn(),
    sendSmsTest: vi.fn(),
    previewAuthChange: vi.fn(),
    applyAuthChange: vi.fn(),
    lockLoginConfig: vi.fn(),
  };
});

vi.mock("@/lib/auth-guards", () => ({ assertAdmin: fx.admin }));
vi.mock("@/lib/config", () => ({
  getFreshSystemConfigMap: async () => ({ ...fx.map }),
}));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: fx.rateLimit }));
vi.mock("next/cache", () => ({ revalidatePath: fx.revalidate }));
vi.mock("@/lib/email", () => ({ sendSavedEffectiveEmailTestNoFallback: fx.sendEmailTest }));
vi.mock("@/lib/sms", () => ({ sendSavedEffectiveSmsTestNoFallback: fx.sendSmsTest }));
vi.mock("@/lib/login-controls", () => ({ lockLoginConfig: fx.lockLoginConfig }));
vi.mock("@/lib/method-policy", () => ({
  previewAuthChange: fx.previewAuthChange,
  applyAuthChange: fx.applyAuthChange,
}));
vi.mock("@/lib/db", () => ({
  db: {
    authTransaction: {
      findMany: vi.fn(async () => fx.authTx.filter((row) => (row.expiresAt as Date) > new Date())),
    },
    $transaction: vi.fn(async (fn: (client: typeof fx.tx) => Promise<unknown>) => fn(fx.tx)),
  },
}));

describe("app/actions/legacy-cleanup.ts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(fx.map)) delete fx.map[key];
    fx.authTx.length = 0;
    vi.stubEnv("ENCRYPTION_KEY", "legacy-cleanup-action-secret-0123456789");
    vi.stubEnv("CLOUDFLARE_WORKER_EMAIL_URL", "");
    vi.stubEnv("CLOUDFLARE_WORKER_API_SECRET", "");
    vi.stubEnv("INBOUND_FORWARD_TO", "");
    vi.stubEnv("TWILIO_ACCOUNT_SID", "");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "");
    vi.stubEnv("TWILIO_PHONE_NUMBER", "");
    fx.admin.mockResolvedValue({ userId: "admin-1", sessionId: "session-1" });
    fx.tx.session.findFirst.mockResolvedValue({ id: "session-1" });
    fx.rateLimit.mockResolvedValue({ success: true });
    fx.previewAuthChange.mockResolvedValue({ blocked: 0, revision: "rev-auth" });
    fx.applyAuthChange.mockResolvedValue(undefined);
    fx.sendEmailTest.mockResolvedValue({ success: true });
    fx.sendSmsTest.mockResolvedValue({ success: true });
    Object.assign(fx.map, {
      email_provider: "smtp",
      smtp_host: "smtp.example.com",
      cloudflare_worker_email_url: "https://worker.example.com",
      cloudflare_worker_api_secret: encryptConfig("secret-worker"),
      sms_provider: "apprise",
      apprise_api_url: "http://apprise:8000",
      apprise_sms_url: encryptConfig(
        JSON.stringify({
          server: "http://apprise:8000",
          channel: "sms",
          raw: "msgbird://" + "a".repeat(25) + "/+15551234567",
        })
      ),
      twilio_account_sid: "AC123",
      twilio_auth_token: encryptConfig("secret-twilio"),
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("tests an effective replacement without writing recipient data or unlocking the other channel", async () => {
    const res = await testLegacyReplacementAction({
      channel: "email",
      recipient: "operator@example.com",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.channel).toBe("email");
    expect(res.testedProvider).toBe("smtp");
    expect(res.keysToRemove).toEqual([
      "cloudflare_worker_email_url",
      "cloudflare_worker_api_secret",
    ]);
    expect(res.status.email.unlock?.confirmationToken).toBe(res.confirmationToken);
    expect(res.status.sms.unlock).toBeNull();
    expect(fx.tx.user.create).not.toHaveBeenCalled();
    expect(fx.tx.user.update).not.toHaveBeenCalled();
    expect(fx.tx.contact.create).not.toHaveBeenCalled();
    expect(fx.tx.signInMethod.create).not.toHaveBeenCalled();
  });

  it("enforces rate limits, recipient syntax, replacement readiness, and non-fallback failure", async () => {
    fx.rateLimit.mockResolvedValueOnce({ success: false });
    expect(
      await testLegacyReplacementAction({ channel: "email", recipient: "a@example.com" })
    ).toEqual({ ok: false, error: expect.any(String) });

    expect(await testLegacyReplacementAction({ channel: "sms", recipient: "not-e164" })).toEqual({
      ok: false,
      error: expect.any(String),
    });
    expect(fx.sendSmsTest).not.toHaveBeenCalled();

    fx.sendEmailTest.mockResolvedValueOnce({ success: false, error: "Provider rejected" });
    expect(
      await testLegacyReplacementAction({ channel: "email", recipient: "a@example.com" })
    ).toEqual({ ok: false, error: "Provider rejected" });
    expect(fx.authTx).toHaveLength(0);

    delete fx.map.smtp_host;
    expect(
      await testLegacyReplacementAction({ channel: "email", recipient: "a@example.com" })
    ).toEqual({ ok: false, error: expect.any(String) });
  });

  it("rejects expired, cross-channel, wrong-session, tampered, stale, lockout-blocked, and replayed confirmations", async () => {
    const tested = await testLegacyReplacementAction({
      channel: "email",
      recipient: "operator@example.com",
    });
    if (!tested.ok) throw new Error("Expected email test success");

    // Cross-channel rejection
    expect(
      await clearLegacyNotificationConfigAction({
        channel: "sms",
        confirmationToken: tested.confirmationToken,
      })
    ).toMatchObject({ ok: false });

    // Wrong session rejection
    fx.admin.mockResolvedValueOnce({ userId: "admin-1", sessionId: "other-session" });
    expect(
      await clearLegacyNotificationConfigAction({
        channel: "email",
        confirmationToken: tested.confirmationToken,
      })
    ).toMatchObject({ ok: false });

    // Stale config change (SMTP host edited after test)
    const oldHost = fx.map.smtp_host;
    fx.map.smtp_host = "other.example.com";
    expect(
      await clearLegacyNotificationConfigAction({
        channel: "email",
        confirmationToken: tested.confirmationToken,
      })
    ).toMatchObject({ ok: false });
    fx.map.smtp_host = oldHost;

    // Expired confirmation rejected
    fx.authTx[0].expiresAt = new Date(Date.now() - 1000);
    expect(
      await clearLegacyNotificationConfigAction({
        channel: "email",
        confirmationToken: tested.confirmationToken,
      })
    ).toMatchObject({ ok: false });

    // Tampered hash rejected
    fx.authTx[0].expiresAt = new Date(Date.now() + 600_000);
    fx.authTx[0].browserHash = "0".repeat(64);
    expect(
      await clearLegacyNotificationConfigAction({
        channel: "email",
        confirmationToken: tested.confirmationToken,
      })
    ).toMatchObject({ ok: false });

    // Restore valid hash and succeed once, then fail on replay
    const revision = effectiveConfigRevision("email", fx.map, process.env);
    const keyState = legacyKeyStateDigest("email", fx.map);
    fx.authTx[0].browserHash = legacyCleanupBindingDigest({
      userId: "admin-1",
      sessionId: "session-1",
      channel: "email",
      provider: "smtp",
      revision,
      keyState,
    });

    // Lockout blocked inside transaction must preserve confirmation token
    fx.previewAuthChange.mockResolvedValueOnce({ blocked: 1, revision: "rev-auth" });
    expect(
      await clearLegacyNotificationConfigAction({
        channel: "email",
        confirmationToken: tested.confirmationToken,
      })
    ).toMatchObject({ ok: false });
    expect(fx.authTx).toHaveLength(1);

    // Other accounts losing sign-in needs the number that applies now, not an older one.
    fx.previewAuthChange.mockResolvedValue({ blocked: 0, affected: 2, revision: "rev-auth" });
    for (const affected of [undefined, 1])
      expect(
        await clearLegacyNotificationConfigAction({
          channel: "email",
          confirmationToken: tested.confirmationToken,
          affected,
        })
      ).toMatchObject({ ok: false, affected: 2 });
    expect(fx.authTx).toHaveLength(1);
    expect(fx.applyAuthChange).not.toHaveBeenCalled();

    const cleared = await clearLegacyNotificationConfigAction({
      channel: "email",
      confirmationToken: tested.confirmationToken,
      affected: 2,
    });
    expect(cleared).toMatchObject({
      ok: true,
      channel: "email",
      removedKeys: ["cloudflare_worker_email_url", "cloudflare_worker_api_secret"],
    });
    expect(fx.map.smtp_host).toBe("smtp.example.com");
    expect(fx.map.twilio_account_sid).toBe("AC123");
    expect(fx.revalidate).toHaveBeenCalledWith("/admin");

    // Replay must fail cleanly
    expect(
      await clearLegacyNotificationConfigAction({
        channel: "email",
        confirmationToken: tested.confirmationToken,
      })
    ).toMatchObject({ ok: false });

    const statusAfter = await getLegacyNotificationStatusAction();
    expect(statusAfter.email.state).toBe("clean");
    expect(statusAfter.sms.state).toBe("replacement_ready");
  });
});
