// Unconfirmed invitation submissions previously inflated sent activity.
// Root cause (#998 + Phase 5-6 security hardening):
// 1. assertSharedPayloadSafe() missed truncated >60-char notes, case-folded/percent-encoded
//    tokens/paths, duplicate title==slug copies, reminder body, and non-public counts in
//    submitPush, while unanchored 4+ char substring scans false-positived on common words.
// 2. delivery-policy.cjs safeOidcEndpoint rejected OIDC_PRIVATE_ORIGIN IP literals allowed at runtime.
// 3. emailConfig() did not trim email_from/EMAIL_FROM like delivery-policy.cjs.
// 4. maskPII() omitted Phase 5B OIDC secret keys and canonical Cloudflare/Twilio DB keys.

import "@/tests/helpers/english-request-locale";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";

const mocks = vi.hoisted(() => ({
  eventFindUnique: vi.fn(),
  rsvpFindUnique: vi.fn(),
  rsvpCreate: vi.fn(),
  rsvpUpdate: vi.fn(),
  rsvpContactUpsert: vi.fn(),
  userFindFirst: vi.fn(),
  activity: vi.fn().mockResolvedValue(undefined),
  sendSms: vi.fn(),
  guard: vi.fn(),
}));

vi.mock("@/lib/activity", () => ({ logActivity: mocks.activity }));
vi.mock("@/lib/db", () => ({
  db: {
    systemConfig: {
      findUnique: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
    },
    event: { findUnique: mocks.eventFindUnique, findMany: vi.fn().mockResolvedValue([]) },
    rSVP: {
      findUnique: mocks.rsvpFindUnique,
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([]),
      create: mocks.rsvpCreate,
      update: mocks.rsvpUpdate,
    },
    invitation: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: "inv-1" }),
      updateMany: vi.fn(),
    },
    rsvpContact: { upsert: mocks.rsvpContactUpsert },
    user: { findFirst: mocks.userFindFirst },
    $executeRaw: vi.fn(),
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
      fn({
        event: { findUnique: mocks.eventFindUnique },
        rSVP: {
          findUnique: mocks.rsvpFindUnique,
          findFirst: vi.fn().mockResolvedValue(null),
          findMany: vi.fn().mockResolvedValue([]),
          create: mocks.rsvpCreate,
          update: mocks.rsvpUpdate,
        },
        invitation: {
          findMany: vi.fn().mockResolvedValue([]),
          create: vi.fn().mockResolvedValue({ id: "inv-1" }),
          updateMany: vi.fn(),
        },
        rsvpContact: { upsert: mocks.rsvpContactUpsert },
        user: { findFirst: mocks.userFindFirst },
        $executeRaw: vi.fn(),
      }),
  },
}));
vi.mock("@/app/actions/event/shared", () => ({
  assertHostOrCohost: mocks.guard,
  eventActionMessage: async (key: string) => key,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: vi.fn() }) }));
vi.mock("@/lib/session", () => ({
  getSession: async () => ({ userId: "host-1", role: "HOST", sessionId: "sess-1" }),
}));
vi.mock("@/lib/rateLimit", () => ({
  rateLimit: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock("@/lib/captcha", () => ({ assertCaptcha: vi.fn() }));
vi.mock("@/lib/config", async (original) => ({
  ...(await original<typeof import("@/lib/config")>()),
  getChannelConfig: async () => ({
    email: true,
    sms: true,
    telegram: false,
    signal: false,
    apprise: true,
  }),
}));
vi.mock("@/lib/sms", () => ({ sendEventInviteSms: mocks.sendSms }));

import { assertSharedPayloadSafe } from "@/lib/notifications/channels";
import { renderPersonalAppriseBody } from "@/lib/notifications/personal-apprise-body";
import { emailConfig } from "@/lib/delivery-config";
import { maskPII } from "@/lib/logger";
import { sendGuestInvitations } from "@/app/actions/event/invites";

const require = createRequire(import.meta.url);
const deliveryPolicy = require("../../lib/delivery-policy.cjs");

describe("Phase 5-6 hardening unit regressions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("hardens assertSharedPayloadSafe against encoding, case folding, truncation, and title/slug collisions", async () => {
    expect(
      assertSharedPayloadSafe("Open https://example.test/%2fe%2fsecret", { isPublicTitle: true })
    ).toEqual({ ok: false, violation: "private_url_or_token" });

    expect(
      assertSharedPayloadSafe("Token TOKEN_ABC123", {
        isPublicTitle: true,
        editToken: "token_abc123",
      })
    ).toEqual({ ok: false, violation: "edit_token" });

    expect(
      assertSharedPayloadSafe("Encoded %74%6f%6b%5f%39%39%39", {
        isPublicTitle: true,
        editToken: "tok_999",
      })
    ).toEqual({ ok: false, violation: "edit_token" });

    // Single-occurrence stripping catches duplicate copy when eventTitle equals eventSlug
    expect(
      assertSharedPayloadSafe("party\nhttps://example.test/dashboard\nparty", {
        isPublicTitle: true,
        eventTitle: "party",
        eventSlug: "party",
      })
    ).toEqual({ ok: false, violation: "event_slug" });

    // Common words/names inside localized boilerplate no longer cause false positives
    const rendered = await renderPersonalAppriseBody(
      {
        kind: "confirmation",
        id: "c1",
        options: {
          eventTitle: "Garden Party",
          eventSlug: "garden-party",
          guestName: "Chang",
          status: "GOING",
          startAt: new Date("2099-01-01"),
          editToken: "secret_tok",
        },
      },
      "en-US",
      "shared",
      {
        id: "e1",
        title: "Garden Party",
        slug: "garden-party",
        visibility: "PUBLIC",
        passwordHash: null,
        status: "PUBLISHED",
        rsvpEnabled: true,
        startAt: new Date("2099-01-01"),
        hostAlertsEnabled: true,
      }
    );
    expect(rendered?.body).toContain("Garden Party");

    // Truncated >60-char guestNote and reminder body are checked via extraFragments
    const longNote = "A".repeat(65) + "secret";
    expect(
      assertSharedPayloadSafe(`Private alert "${longNote.slice(0, 60)}…"`, {
        isPublicTitle: false,
        guestNote: longNote,
        extraFragments: [{ violation: "guest_note", value: `${longNote.slice(0, 60)}…` }],
      })
    ).toEqual({ ok: false, violation: "guest_note" });

    // MED-02: documented rsvp.* dashboard hostname and private event titled "Event" pass cleanly
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://rsvp.example.org");
    const rsvpHostNotice = await renderPersonalAppriseBody(
      {
        kind: "event_update",
        operation: "updates",
        id: "u1",
        eventSlug: "secret-event",
        eventTitle: "Event",
        hostName: "Host",
        body: "Secret update",
      },
      "en-US",
      "shared",
      {
        id: "e-priv",
        title: "Event",
        slug: "secret-event",
        visibility: "PRIVATE",
        passwordHash: "hash",
        status: "PUBLISHED",
        rsvpEnabled: true,
        startAt: new Date("2099-01-01"),
        hostAlertsEnabled: true,
      }
    );
    expect(rsvpHostNotice?.body).toBe(
      "An event you follow has a new update. Open your dashboard to read it.\nhttps://rsvp.example.org/dashboard"
    );
    expect(
      assertSharedPayloadSafe(
        "An event you follow has a new update. Open your dashboard to read it.\nEvent\nhttps://rsvp.example.org/dashboard",
        {
          isPublicTitle: false,
          expectedDashboardUrl: "https://rsvp.example.org/dashboard",
          eventTitle: "Event",
          allowedBoilerplate: [
            "An event you follow has a new update. Open your dashboard to read it.",
          ],
        }
      )
    ).toEqual({ ok: false, violation: "non_public_event_title" });

    // MED-03: NFKC full-width, 3-layer & >8-layer encodings, unexpected origins, and duplicate dashboard URLs fail closed
    expect(
      assertSharedPayloadSafe("ｔｏｋｅｎ=abc123\nhttps://rsvp.example.org/dashboard", {
        isPublicTitle: true,
        expectedDashboardUrl: "https://rsvp.example.org/dashboard",
      })
    ).toEqual({ ok: false, violation: "private_url_or_token" });
    expect(
      assertSharedPayloadSafe(
        "Link https://rsvp.example.org/%25252fe%25252fsecret\nhttps://rsvp.example.org/dashboard",
        {
          isPublicTitle: true,
          expectedDashboardUrl: "https://rsvp.example.org/dashboard",
        }
      )
    ).toEqual({ ok: false, violation: "private_url_or_token" });
    expect(
      assertSharedPayloadSafe(
        "Deep " + encodeURIComponent(encodeURIComponent(encodeURIComponent("%2525252525252561"))),
        { isPublicTitle: true }
      )
    ).toEqual({ ok: false, violation: "encoded_payload" });
    expect(
      assertSharedPayloadSafe(
        "Update\nhttps://rsvp.example.org/dashboard\nhttps://other.evil/dashboard",
        {
          isPublicTitle: true,
          expectedDashboardUrl: "https://rsvp.example.org/dashboard",
        }
      )
    ).toEqual({ ok: false, violation: "private_url_or_token" });
    expect(
      assertSharedPayloadSafe(
        "Update\nhttps://events.example.org/dashboard\nhttps://events.example.org/dashboard",
        {
          isPublicTitle: true,
          expectedDashboardUrl: "https://events.example.org/dashboard",
        }
      )
    ).toEqual({ ok: false, violation: "private_url_or_token" });
    expect(
      assertSharedPayloadSafe("Prefix https://rsvp.example.org/dashboard/e/secret", {
        isPublicTitle: true,
        expectedDashboardUrl: "https://rsvp.example.org/dashboard",
      })
    ).toEqual({ ok: false, violation: "private_url_or_token" });
  });

  it("matches OIDC_PRIVATE_ORIGIN IP literals between delivery-policy.cjs and runtime", () => {
    const env = { OIDC_PRIVATE_ORIGIN: "https://10.0.0.5:8443" };
    expect(deliveryPolicy.safeOidcEndpoint(new URL("https://10.0.0.5:8443"), env)).toBe(true);
    expect(deliveryPolicy.safeOidcEndpoint(new URL("https://10.0.0.6:8443"), env)).toBe(false);
    expect(
      deliveryPolicy.safeOidcEndpoint(new URL("https://[::ffff:10.0.0.5]:8443"), {
        OIDC_PRIVATE_ORIGIN: "https://[::ffff:10.0.0.5]:8443",
      })
    ).toBe(false);
  });

  it("trims email_from / EMAIL_FROM in emailConfig", () => {
    expect(emailConfig({ email_from: "  trimmed@example.com  " }).from).toBe("trimmed@example.com");
  });

  it("masks Phase 5B OIDC and canonical legacy secret keys in maskPII", () => {
    const masked = maskPII({
      clientSecret: "sec-1",
      oidc_google_secret: "sec-2",
      oidc_telegram_secret: "sec-3",
      oidc_custom_secret: "sec-4",
      cloudflare_api_token: "sec-5",
      cloudflare_worker_api_secret: "sec-6",
      twilio_auth_token: "sec-7",
    }) as Record<string, string>;
    for (const key of Object.keys(masked)) {
      expect(masked[key]).toBe("••••••••");
    }
  });

  it("records invitation activity only after a confirmed submission", async () => {
    mocks.guard.mockResolvedValue({ id: "evt-1", status: "PUBLISHED", rsvpEnabled: true });
    mocks.eventFindUnique.mockResolvedValue({
      id: "evt-1",
      slug: "party",
      title: "Party",
      status: "PUBLISHED",
      uiLocale: "en-US",
      host: { name: "Host", email: "host@example.com" },
    });
    mocks.userFindFirst.mockResolvedValue({ id: "user-1", preferredLocale: null });
    mocks.rsvpCreate.mockResolvedValue({ id: "rsvp-1", guestName: "Alice", editToken: "tok-1" });
    const submit = () =>
      sendGuestInvitations(
        "evt-1",
        [
          {
            name: "Alice",
            contact: "+15550001234",
            expectedDisposition: "new",
            expectedGuestName: "Alice",
          },
        ],
        null
      );
    mocks.sendSms.mockRejectedValueOnce(new Error("SMS submission not confirmed"));
    expect(await submit()).toMatchObject({ success: false, results: [{ status: "failed" }] });
    expect(mocks.sendSms).toHaveBeenCalledTimes(1);
    expect(mocks.activity).not.toHaveBeenCalled();
    mocks.sendSms.mockResolvedValueOnce(undefined);
    expect(await submit()).toMatchObject({ success: true, results: [{ status: "sent" }] });
    expect(mocks.activity).toHaveBeenCalledTimes(1);
  });
});
