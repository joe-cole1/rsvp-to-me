// #962 review (task 6985fd04): notification verification codes ignored the
// browser language.
//
// Found: 2026-12-04, review of PR #963. Adding a notification email or phone
// from Profile (or a guest verifying a contact for their RSVP) sent the code
// from requestDestinationProof, which resolved saved language -> site default
// (before #962: -> English) and skipped the requesting browser's choice. A
// signed-in person with no saved language browsing in Dutch on a Spanish-default
// site got a Spanish code, although docs/admin/localization.md promises
// saved -> browser -> default for profile contact verification.
// The code goes to the person asking for it, so the order is now saved ->
// browser -> event language (guests) -> site default -> English.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "../integration/helpers/db";
const m = vi.hoisted(() => ({
  user: vi.fn(),
  deliver: vi.fn(),
  browser: vi.fn<() => Promise<string | null>>(),
}));
vi.mock("@/i18n/server", async (original) => ({
  ...(await original<typeof import("@/i18n/server")>()),
  getBrowserLocale: m.browser,
}));
vi.mock("@/lib/session-user", () => ({ getSessionUser: m.user }));
vi.mock("@/lib/config", async (original) => ({
  ...(await original<typeof import("@/lib/config")>()),
  getChannelConfig: async () => ({ email: true, sms: true }),
}));
vi.mock("@/lib/clientIp", () => ({
  isTrustedIpConfigured: () => true,
  getClientIp: async () => "127.0.0.1",
}));
vi.mock("@/lib/rateLimit", () => ({ rateLimit: async () => ({ success: true }) }));
vi.mock("@/lib/notifications/service", async (original) => ({
  ...(await original<typeof import("@/lib/notifications/service")>()),
  deliver: m.deliver,
  offeredChannels: async () => ["email", "sms"],
}));
import { requestDestinationProof } from "@/lib/notifications/manage";

async function fixture(preferredLocale: string | null = null) {
  await db.systemConfig.create({ data: { key: "default_locale", value: "es-ES" } });
  const host = await db.user.create({ data: { email: "host@example.com", role: "HOST" } });
  const user = await db.user.create({ data: { email: "account@example.com", preferredLocale } });
  const event = await db.event.create({
    data: {
      title: "Proof locale",
      slug: "proof-locale",
      hostId: host.id,
      startAt: new Date("2099-01-01"),
      status: "PUBLISHED",
      uiLocale: "de-DE",
    },
  });
  const rsvp = await db.rSVP.create({
    data: {
      eventId: event.id,
      guestName: "Guest",
      guestEmail: "guest@example.com",
      status: "GOING",
    },
  });
  m.user.mockResolvedValue({ id: user.id, role: "GUEST", preferredLocale });
  return {
    profile: { kind: "profile" as const },
    guest: { kind: "rsvp" as const, slug: event.slug, token: rsvp.editToken },
  };
}
async function codeLocale(scope: unknown, destination: string) {
  await requestDestinationProof(scope, { channel: "email", destination });
  return m.deliver.mock.calls.at(-1)![1][0].locale as string;
}

beforeEach(async () => {
  await truncateAll();
  vi.clearAllMocks();
  m.browser.mockResolvedValue(null);
  m.deliver.mockResolvedValue({ summary: { accepted: 1, uncertain: 0 } });
});

describe("#962 review: verification code language", () => {
  it("uses the browser's choice for a profile code without a saved language", async () => {
    const { profile } = await fixture();
    m.browser.mockResolvedValue("nl-NL");
    expect(await codeLocale(profile, "new@example.com")).toBe("nl-NL");
  });

  it("uses the browser's choice before the event's language for a guest", async () => {
    const { guest } = await fixture();
    m.browser.mockResolvedValue("nl-NL");
    expect(await codeLocale(guest, "guest2@example.com")).toBe("nl-NL");
  });

  it("keeps a saved language ahead of the browser", async () => {
    const { profile } = await fixture("en-US");
    m.browser.mockResolvedValue("nl-NL");
    expect(await codeLocale(profile, "new@example.com")).toBe("en-US");
  });

  it("falls back to the event's language, then the site default, without a browser choice", async () => {
    const { profile, guest } = await fixture();
    expect(await codeLocale(guest, "guest2@example.com")).toBe("de-DE");
    expect(await codeLocale(profile, "new@example.com")).toBe("es-ES");
  });
});
