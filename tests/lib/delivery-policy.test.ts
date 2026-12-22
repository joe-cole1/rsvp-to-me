import { describe, expect, it } from "vitest";
import {
  configDigestValue,
  detectLegacyTransportStatus,
  encryptConfigValue,
  evaluateAdminEligibility,
  resolveEffectiveEmailProvider,
  resolveEffectiveSmsProvider,
} from "@/lib/delivery-policy.cjs";

const secret = "delivery-policy-test-secret-0123456789abcdef";
const server = "https://apprise.example.com";
const sealedSms = encryptConfigValue(
  JSON.stringify({ server, channel: "sms", raw: "msgbird://" + "a".repeat(25) + "/+15551234567" }),
  secret
);
const sealedEmail = encryptConfigValue(
  JSON.stringify({
    server,
    channel: "email",
    raw: "mailtos://user:pass@smtp.example.com:587?mode=starttls",
  }),
  secret
);
const sealedSignal = encryptConfigValue(
  JSON.stringify({ server, channel: "signal", raw: "signals://signal.example.com/+15551234567" }),
  secret
);
const sealedBotToken = encryptConfigValue("12345678:" + "a".repeat(35), secret);

const baseEnv = {
  NODE_ENV: "production",
  ENCRYPTION_KEY: secret,
  NEXT_PUBLIC_APP_URL: "https://rsvp.example.com",
} as NodeJS.ProcessEnv;

function personalConnection(overrides: Record<string, unknown> = {}) {
  return {
    id: "conn-1",
    userId: "admin-1",
    channel: "apprise",
    providerKey: "pushover",
    endpointKind: "reviewed_provider",
    status: "ACTIVE",
    verifiedAt: new Date("2026-01-01"),
    revokedAt: null,
    generation: 2,
    destination: encryptConfigValue(
      JSON.stringify({
        userId: "admin-1",
        provider: "pushover",
        server,
        urls: "pover://user@token",
      }),
      secret
    ),
    ...overrides,
  };
}

function makeMethod(service: string, extra: Record<string, unknown> = {}) {
  return {
    kind: extra.kind ?? "delivery",
    service,
    verifiedAt: extra.verifiedAt === undefined ? new Date("2026-01-01") : extra.verifiedAt,
    revokedAt: null,
    delivery:
      extra.kind === "passkey" || extra.kind === "federated"
        ? null
        : {
            channel: service,
            destination: extra.destination ?? "admin@example.com",
            revokedAt: null,
            botId: extra.botId ?? null,
            connectionId: extra.connectionId ?? null,
            connectionGeneration: extra.connectionGeneration ?? null,
            connection: extra.connection ?? null,
          },
    passkey: extra.passkey ?? null,
    federated: extra.federated ?? null,
  };
}

describe("lib/delivery-policy.cjs", () => {
  describe("effective provider selection", () => {
    it("respects valid surviving DB selections and defaults without promoting dormant credentials", () => {
      expect(
        resolveEffectiveEmailProvider(
          { email_provider: "smtp", smtp_host: "smtp.example.com" },
          { ...baseEnv, EMAIL_PROVIDER: "cloudflare_api", CLOUDFLARE_ACCOUNT_ID: "a".repeat(32) }
        )
      ).toMatchObject({ provider: "smtp", source: "database", retiredSelected: false });

      // Implicit Cloudflare Worker must not auto-promote dormant SMTP_HOST or CLOUDFLARE_ACCOUNT_ID.
      expect(
        resolveEffectiveEmailProvider(
          { smtp_host: "dormant.example.com", cloudflare_account_id: "a".repeat(32) },
          { ...baseEnv, CLOUDFLARE_WORKER_EMAIL_URL: "https://worker.example.com" }
        )
      ).toMatchObject({
        provider: "retired",
        source: "default",
        retiredSelected: true,
        legacyImplicit: true,
      });

      // Unaffected SMTP installation with stale/dormant CLOUDFLARE_ACCOUNT_ID still uses SMTP.
      expect(
        resolveEffectiveEmailProvider(
          {},
          { ...baseEnv, SMTP_HOST: "smtp.example.com", CLOUDFLARE_ACCOUNT_ID: "a".repeat(32) }
        )
      ).toMatchObject({ provider: "smtp", source: "default", retiredSelected: false });
    });

    it("requires explicit replacement when DB selects a retired provider and fails closed on invalid env selectors", () => {
      expect(
        resolveEffectiveEmailProvider(
          { email_provider: "cloudflare", smtp_host: "smtp.example.com" },
          baseEnv
        )
      ).toMatchObject({ provider: "retired", source: "database", retiredSelected: true });

      expect(
        resolveEffectiveEmailProvider(
          { email_provider: "cloudflare", smtp_host: "smtp.example.com" },
          { ...baseEnv, EMAIL_PROVIDER: "smtp" }
        )
      ).toMatchObject({ provider: "smtp", source: "environment", retiredSelected: true });

      expect(
        resolveEffectiveEmailProvider(
          { email_provider: "cloudflare" },
          { ...baseEnv, EMAIL_PROVIDER: "bogus" }
        )
      ).toMatchObject({ provider: "invalid", source: "environment", retiredSelected: true });

      expect(
        resolveEffectiveSmsProvider(
          { sms_provider: "twilio", apprise_sms_url: sealedSms },
          { ...baseEnv, APPRISE_API_URL: server }
        )
      ).toMatchObject({ provider: "retired", source: "database", retiredSelected: true });

      expect(
        resolveEffectiveSmsProvider(
          { sms_provider: "twilio" },
          { ...baseEnv, SMS_PROVIDER: "apprise" }
        )
      ).toMatchObject({ provider: "apprise", source: "environment", retiredSelected: true });
    });

    it("treats historically implicit Twilio credentials as retired without promoting dormant Apprise", () => {
      const env = {
        ...baseEnv,
        TWILIO_ACCOUNT_SID: "AC123",
        APPRISE_API_URL: server,
        APPRISE_SMS_URL: "msgbird://" + "a".repeat(25) + "/+15551234567",
      };
      expect(resolveEffectiveSmsProvider({}, env)).toMatchObject({
        provider: "retired",
        retiredSelected: true,
        legacyImplicit: true,
      });

      // Before Phase 4 (when Apprise didn't exist cleanly), Apprise wasn't active alongside Twilio.
      expect(
        resolveEffectiveSmsProvider(
          { twilio_account_sid: "AC123", apprise_api_url: server, apprise_sms_url: sealedSms },
          baseEnv,
          { hasPhase4Schema: false }
        )
      ).toMatchObject({ provider: "retired", retiredSelected: true, legacyImplicit: true });

      // Existing clean Apprise installation without explicit sms_provider keeps Apprise default.
      expect(
        resolveEffectiveSmsProvider(
          { apprise_api_url: server, apprise_sms_url: sealedSms },
          baseEnv
        )
      ).toMatchObject({ provider: "apprise", source: "default", retiredSelected: false });
    });
  });

  describe("administrator eligibility", () => {
    const emailMap = {
      email_provider: "smtp",
      smtp_host: "smtp.example.com",
    };

    it("handles zero admins, partial loss, total loss, deleted/scheduled accounts, and pending accounts", () => {
      const zero = evaluateAdminEligibility([], emailMap, baseEnv);
      expect(zero.totalAdmins).toBe(0);
      expect(zero.hasViableAdmin).toBe(false);

      const activeAdmins = [
        {
          id: "system",
          role: "ADMIN",
          email: "sys@example.com",
          activatedAt: new Date(),
          methods: [],
        },
        {
          id: "deleted",
          role: "ADMIN",
          email: "del@example.com",
          deletedAt: new Date(),
          activatedAt: new Date(),
          methods: [makeMethod("email", { destination: "del@example.com" })],
        },
        {
          id: "scheduled",
          role: "ADMIN",
          email: "sched@example.com",
          deletionScheduledAt: new Date(Date.now() + 86400000),
          activatedAt: new Date(),
          methods: [makeMethod("email", { destination: "sched@example.com" })],
        },
        {
          id: "pending-email",
          role: "ADMIN",
          email: "pending@example.com",
          phone: null,
          activatedAt: null,
          methods: [makeMethod("email", { destination: "pending@example.com", verifiedAt: null })],
        },
        {
          id: "sms-only-losing",
          role: "ADMIN",
          email: null,
          phone: "+15551234567",
          activatedAt: new Date(),
          methods: [makeMethod("sms", { destination: "+15551234567" })],
        },
      ];

      for (const raw of [
        "vonage://abcdef12:abcdefgh@+12025550100",
        "telnyx://KEY" + "a".repeat(48) + "@+12025550100",
      ]) {
        const map = {
          sms_provider: "apprise",
          apprise_api_url: server,
          apprise_sms_url: encryptConfigValue(
            JSON.stringify({ server, channel: "sms", raw }),
            secret
          ),
        };
        expect(
          evaluateAdminEligibility(
            activeAdmins.filter((a) => a.id === "sms-only-losing"),
            map,
            baseEnv,
            { allowConsole: false }
          ).viableAdmins
        ).toBe(1);
      }
      const res = evaluateAdminEligibility(activeAdmins, emailMap, baseEnv, {
        allowConsole: false,
      });
      expect(res.totalAdmins).toBe(2);
      expect(res.viableAdmins).toBe(1);
      expect(res.losingAdmins).toBe(1);
      expect(res.hasViableAdmin).toBe(true);

      // Remove email transport in production -> console cannot sustain pending-email admin.
      const none = evaluateAdminEligibility(activeAdmins, {}, baseEnv, { allowConsole: false });
      expect(none.totalAdmins).toBe(2);
      expect(none.viableAdmins).toBe(0);
      expect(none.hasViableAdmin).toBe(false);
    });

    it("evaluates v2.2.1 legacy admins, passkeys, OIDC, Telegram, Signal, personal endpoints, and exclusions", () => {
      // v2.2.1 legacy schema (no SignInMethod table)
      const legacyResult = evaluateAdminEligibility(
        [{ id: "a1", role: "ADMIN", email: "a1@example.com", phone: null }],
        {
          email_provider: "apprise",
          apprise_api_url: server,
          apprise_email_url: sealedEmail,
          email_from: "RSVP <noreply@example.com>",
        },
        baseEnv,
        { hasPhase5Methods: false, allowConsole: false }
      );
      expect(legacyResult.viableAdmins).toBe(1);

      const oidcMap = {
        apprise_api_url: server,
        apprise_sms_url: sealedSms,
        sms_provider: "apprise",
        apprise_signal_url: sealedSignal,
        telegram_server: server,
        telegram_bot_id: "12345678",
        telegram_bot_username: "rsvp_bot",
        telegram_bot_token: sealedBotToken,
        push_pushover: "true",
        push_ntfy: "true",
        oidc_google_enabled: "true",
        oidc_google_client_id: "google-client-1",
        oidc_google_secret: encryptConfigValue(
          JSON.stringify(["google", "https://accounts.google.com", "google-client-1", "sec"]),
          secret
        ),
      };

      const admins = [
        // Contactless live admin via passkey matching NEXT_PUBLIC_APP_URL RP ID
        {
          id: "passkey-ok",
          role: "ADMIN",
          email: null,
          phone: null,
          activatedAt: new Date(),
          methods: [
            makeMethod("passkey", { kind: "passkey", passkey: { rpId: "rsvp.example.com" } }),
          ],
        },
        // Passkey with mismatched RP ID -> not viable
        {
          id: "passkey-wrong-rp",
          role: "ADMIN",
          email: null,
          phone: null,
          activatedAt: new Date(),
          methods: [
            makeMethod("passkey", { kind: "passkey", passkey: { rpId: "old.example.com" } }),
          ],
        },
        // OIDC Google -> viable
        {
          id: "oidc-ok",
          role: "ADMIN",
          email: null,
          phone: null,
          activatedAt: new Date(),
          methods: [
            makeMethod("oidc:google", {
              kind: "federated",
              federated: { provider: "google", issuer: "https://accounts.google.com", botId: null },
            }),
          ],
        },
        // Personal-only without self-starting source method -> NOT viable
        {
          id: "personal-only",
          role: "ADMIN",
          email: null,
          phone: null,
          activatedAt: new Date(),
          methods: [
            makeMethod("pushover", {
              destination: "Pushover",
              connectionId: "conn-1",
              connectionGeneration: 2,
              connection: personalConnection({ userId: "personal-only" }),
            }),
          ],
        },
        // Shared endpoint + unknown service only -> NOT viable
        {
          id: "unknown-ntfy",
          role: "ADMIN",
          email: null,
          phone: "+15551234567",
          activatedAt: new Date(),
          methods: [
            makeMethod("web_push", { destination: "+15551234567" }),
            makeMethod("ntfy", { destination: "Ntfy" }),
          ],
        },
      ];

      const evalRes = evaluateAdminEligibility(admins, oidcMap, baseEnv, { allowConsole: false });
      expect(evalRes.totalAdmins).toBe(5);
      expect(evalRes.viableAdmins).toBe(2);
      expect(evalRes.losingAdmins).toBe(3);

      // Personal endpoint with valid self-starting Signal method works if generation matches, fails if stale.
      const withSelfStart = {
        id: "admin-1",
        role: "ADMIN",
        email: null,
        phone: "+15551234567",
        activatedAt: new Date(),
        methods: [
          makeMethod("signal", { destination: "+15551234567" }),
          makeMethod("pushover", {
            destination: "Pushover",
            connectionId: "conn-1",
            connectionGeneration: 2,
            connection: personalConnection({ userId: "admin-1", generation: 1 }),
          }),
        ],
      };
      expect(
        evaluateAdminEligibility(
          [
            {
              ...withSelfStart,
              methods: [withSelfStart.methods[1]],
            },
          ],
          oidcMap,
          baseEnv,
          { allowConsole: false }
        ).viableAdmins
      ).toBe(0);
    });
  });

  describe("legacy remediation status detection", () => {
    it("reports all 5 states cleanly for email and SMS", () => {
      expect(detectLegacyTransportStatus({}, baseEnv)).toMatchObject({
        email: { state: "clean" },
        sms: { state: "clean" },
      });

      expect(
        detectLegacyTransportStatus({ email_provider: "cloudflare" }, baseEnv).email.state
      ).toBe("retired_selected");

      expect(
        detectLegacyTransportStatus(
          { email_provider: "smtp", cloudflare_worker_email_url: "https://w.example.com" },
          baseEnv
        ).email.state
      ).toBe("replacement_missing");

      expect(
        detectLegacyTransportStatus(
          {
            email_provider: "smtp",
            smtp_host: "smtp.example.com",
            cloudflare_worker_email_url: "https://w.example.com",
          },
          baseEnv
        ).email.state
      ).toBe("replacement_ready");

      expect(
        detectLegacyTransportStatus(
          { email_provider: "smtp", smtp_host: "smtp.example.com" },
          { ...baseEnv, CLOUDFLARE_WORKER_EMAIL_URL: "https://w.example.com" }
        ).email.state
      ).toBe("env_only");

      expect(
        detectLegacyTransportStatus(
          {
            sms_provider: "apprise",
            apprise_api_url: server,
            apprise_sms_url: sealedSms,
            twilio_account_sid: "AC123",
          },
          baseEnv
        ).sms.state
      ).toBe("replacement_ready");
    });

    it("produces deterministic configDigestValue digests", () => {
      expect(configDigestValue(secret, "d", "a", "b")).toHaveLength(64);
      expect(configDigestValue(secret, "d", "a", "b")).not.toBe(
        configDigestValue(secret, "d", "a", "c")
      );
    });
  });
});
