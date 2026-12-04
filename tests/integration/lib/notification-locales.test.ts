// #962: notifications to recipients without a saved language use the event's
// language, then the administrator's installation default (then English). A
// responding guest's own browser choice sits just below their saved language.
import "@/tests/helpers/english-request-locale";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "../helpers/db";
const m = vi.hoisted(() => ({ dispatch: vi.fn() }));
vi.mock("@/lib/session-user", () => ({ getSessionUser: async () => null }));
vi.mock("@/lib/config", async (original) => ({
  ...(await original<typeof import("@/lib/config")>()),
  getChannelConfig: async () => ({ email: true, sms: true }),
}));
vi.mock("@/lib/notifications/dispatch", () => ({ dispatchNotification: m.dispatch }));
import { resolveRecipients, recipientSelect } from "@/lib/notifications/resolve";
import { notifyRsvp, resolveHostRecipients } from "@/lib/notifications/service";

const setSiteLanguage = (value: string) =>
  db.systemConfig.create({ data: { key: "default_locale", value } });

async function fixture() {
  const host = await db.user.create({ data: { email: "host@example.com", role: "HOST" } });
  const dutch = await db.user.create({
    data: { email: "dutch@example.com", preferredLocale: "nl-NL" },
  });
  const retired = await db.user.create({
    data: { email: "retired@example.com", preferredLocale: "retired" },
  });
  const event = await db.event.create({
    data: {
      title: "Locale fixture",
      slug: "locale-fixture",
      hostId: host.id,
      startAt: new Date("2099-01-01"),
      status: "PUBLISHED",
    },
  });
  const guest = (guestName: string, guestEmail: string, userId?: string) =>
    db.rSVP.create({
      data: { eventId: event.id, guestName, guestEmail, userId, status: "GOING" },
    });
  const rsvps = [
    await guest("Dutch", "dutch@example.com", dutch.id),
    await guest("Retired", "retired@example.com", retired.id),
    await guest("Anonymous", "anon@example.com"),
  ];
  const rows = await db.rSVP.findMany({
    where: { id: { in: rsvps.map((row) => row.id) } },
    select: recipientSelect,
  });
  const localeOf = async (browserLocale?: "de-DE") => {
    const recipients = await resolveRecipients("updates", rows, undefined, false, browserLocale);
    return Object.fromEntries(
      recipients.map((r) => [rsvps.find((row) => row.id === r.id)!.guestName, r.locale])
    );
  };
  return { event, rsvps, rows, localeOf };
}

beforeEach(async () => {
  await truncateAll();
  vi.clearAllMocks();
  m.dispatch.mockResolvedValue({ summary: { accepted: 1, uncertain: 0 } });
});

describe("#962 notification languages", () => {
  it("uses English for recipients without a saved language when no site default is set", async () => {
    const { localeOf } = await fixture();
    expect(await localeOf()).toEqual({ Dutch: "nl-NL", Retired: "en-US", Anonymous: "en-US" });
  });

  it("uses the site default for recipients without a supported saved language", async () => {
    const { localeOf } = await fixture();
    await setSiteLanguage("es-ES");
    expect(await localeOf()).toEqual({ Dutch: "nl-NL", Retired: "es-ES", Anonymous: "es-ES" });
  });

  it("falls back to English when the stored site default is unsupported", async () => {
    const { localeOf } = await fixture();
    await setSiteLanguage("fr-FR");
    expect(await localeOf()).toEqual({ Dutch: "nl-NL", Retired: "en-US", Anonymous: "en-US" });
  });

  it("puts a responding guest's browser choice below a saved language only", async () => {
    const { localeOf } = await fixture();
    await setSiteLanguage("es-ES");
    expect(await localeOf("de-DE")).toEqual({
      Dutch: "nl-NL",
      Retired: "de-DE",
      Anonymous: "de-DE",
    });
  });

  it("uses the site default for an organizer without a saved language", async () => {
    const { event } = await fixture();
    await setSiteLanguage("de-DE");
    expect((await resolveHostRecipients(event.id, false))[0].locale).toBe("de-DE");
  });

  it("renders a guest confirmation in the browser language it was given", async () => {
    const { rsvps } = await fixture();
    await setSiteLanguage("es-ES");
    const anonymous = rsvps[2];
    const message = { kind: "confirmation", id: anonymous.id, options: {} } as never;
    await notifyRsvp(anonymous.id, message, "nl-NL");
    expect(m.dispatch.mock.calls[0][1][0].locale).toBe("nl-NL");
    await notifyRsvp(anonymous.id, message);
    expect(m.dispatch.mock.calls[1][1][0].locale).toBe("es-ES");
  });

  describe("event language", () => {
    const setEventLanguage = (id: string, uiLocale: string | null) =>
      db.event.update({ where: { id }, data: { uiLocale } });

    it("uses the event's language before the site default", async () => {
      const { event, localeOf } = await fixture();
      await setSiteLanguage("es-ES");
      await setEventLanguage(event.id, "de-DE");
      expect(await localeOf()).toEqual({ Dutch: "nl-NL", Retired: "de-DE", Anonymous: "de-DE" });
    });

    it("keeps a saved language and the responding browser's choice ahead of the event's", async () => {
      const { event, rsvps, localeOf } = await fixture();
      await setEventLanguage(event.id, "de-DE");
      expect((await localeOf()).Dutch).toBe("nl-NL");
      const anonymous = rsvps[2];
      const message = { kind: "confirmation", id: anonymous.id, options: {} } as never;
      await notifyRsvp(anonymous.id, message, "es-ES");
      expect(m.dispatch.mock.calls[0][1][0].locale).toBe("es-ES");
      await notifyRsvp(anonymous.id, message);
      expect(m.dispatch.mock.calls[1][1][0].locale).toBe("de-DE");
    });

    it("follows the site default for an event without a supported language", async () => {
      const { event, localeOf } = await fixture();
      await setSiteLanguage("es-ES");
      await setEventLanguage(event.id, "fr-FR");
      expect((await localeOf()).Anonymous).toBe("es-ES");
      await setEventLanguage(event.id, null);
      expect((await localeOf()).Anonymous).toBe("es-ES");
    });

    it("uses each event's own language in one batch", async () => {
      const { event, rows } = await fixture();
      await setEventLanguage(event.id, "de-DE");
      const other = await db.event.create({
        data: {
          title: "Other",
          slug: "locale-other",
          hostId: event.hostId,
          startAt: new Date("2099-01-01"),
          uiLocale: "nl-NL",
        },
      });
      const otherRow = await db.rSVP.create({
        data: {
          eventId: other.id,
          guestName: "Other",
          guestEmail: "other@example.com",
          status: "GOING",
        },
        select: recipientSelect,
      });
      const recipients = await resolveRecipients("updates", [rows[2], otherRow], undefined, false);
      expect(recipients.map((recipient) => recipient.locale)).toEqual(["de-DE", "nl-NL"]);
    });

    it("alerts an organizer without a saved language in the event's language", async () => {
      const { event } = await fixture();
      await setSiteLanguage("es-ES");
      await setEventLanguage(event.id, "nl-NL");
      expect((await resolveHostRecipients(event.id, false))[0].locale).toBe("nl-NL");
    });
  });
});
