// #962: an event page uses the event's language for visitors without their own
// choice. Events that answer "not found" must not reveal their setting.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, truncateAll } from "../helpers/db";
const m = vi.hoisted(() => ({ header: vi.fn<(name: string) => string | null>() }));
vi.mock("next/headers", () => ({ headers: async () => ({ get: m.header }) }));
import {
  eventFallbackLocales,
  getEventFallbackLocale,
  getRequestEventLocale,
} from "@/i18n/event-locale";

async function event(
  slug: string,
  data: { uiLocale?: string | null; status?: "DRAFT" | "PUBLISHED" | "CANCELLED" | "DELETED" }
) {
  const host = await db.user.upsert({
    where: { email: "host@example.com" },
    update: {},
    create: { email: "host@example.com", role: "HOST" },
  });
  return db.event.create({
    data: { title: slug, slug, hostId: host.id, startAt: new Date("2099-01-01"), ...data },
  });
}
const requestFor = (slug: string | null) =>
  m.header.mockImplementation((name) => (name === "x-event-slug" ? slug : null));

beforeEach(async () => {
  await truncateAll();
  vi.clearAllMocks();
});

describe("#962 request event language", () => {
  it("uses the language of the requested event", async () => {
    await event("party", { uiLocale: "de-DE", status: "PUBLISHED" });
    requestFor("party");
    expect(await getRequestEventLocale()).toBe("de-DE");
  });

  it("decodes the slug the proxy forwards", async () => {
    await event("fête", { uiLocale: "nl-NL", status: "PUBLISHED" });
    requestFor("f%C3%AAte");
    expect(await getRequestEventLocale()).toBe("nl-NL");
  });

  it.each([
    ["a missing event", null, "missing"],
    ["a cancelled event", "CANCELLED", "cancelled"],
  ] as const)("reveals nothing for %s", async (_label, status, slug) => {
    if (status) await event(slug, { uiLocale: "de-DE", status });
    requestFor(slug);
    expect(await getRequestEventLocale()).toBeNull();
  });

  it.each(["DRAFT", "DELETED"] as const)(
    "applies to a %s event, whose page answers rather than 404s",
    async (status) => {
      await event("shown", { uiLocale: "es-ES", status });
      requestFor("shown");
      expect(await getRequestEventLocale()).toBe("es-ES");
    }
  );

  it("names no language without a forwarded event or with an unsupported one", async () => {
    await event("plain", { status: "PUBLISHED" });
    await event("retired", { uiLocale: "fr-FR", status: "PUBLISHED" });
    requestFor(null);
    expect(await getRequestEventLocale()).toBeNull();
    requestFor("plain");
    expect(await getRequestEventLocale()).toBeNull();
    requestFor("retired");
    expect(await getRequestEventLocale()).toBeNull();
    requestFor("%E0%A4%A");
    expect(await getRequestEventLocale()).toBeNull();
  });
});

describe("#962 message fallback language", () => {
  it("uses the event's language, then the site default, then English", async () => {
    const own = await event("own", { uiLocale: "de-DE" });
    const plain = await event("plain", {});
    expect(await getEventFallbackLocale(own.id)).toBe("de-DE");
    expect(await getEventFallbackLocale(plain.id)).toBe("en-US");
    await db.systemConfig.create({ data: { key: "default_locale", value: "es-ES" } });
    const fallback = await eventFallbackLocales([own.id, plain.id, null]);
    expect([fallback(own.id), fallback(plain.id), fallback(null), fallback("gone")]).toEqual([
      "de-DE",
      "es-ES",
      "es-ES",
      "es-ES",
    ]);
  });
});

// #981: a failed lookup falls back without writing the raw error, whose message
// can carry personal data, to the logs.
describe("#981 language lookup failures", () => {
  const SECRET = "guest@example.com +15555550123 tok_live_abc123";

  function captureConsole() {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    return { error, warn };
  }

  it.each([
    ["event", "findUnique", () => (requestFor("party"), getRequestEventLocale())],
    ["events", "findMany", () => eventFallbackLocales(["event-1"]).then((f) => f("event-1"))],
  ] as const)("logs a %s fallback with frames but no message", async (source, method, run) => {
    const { error, warn } = captureConsole();
    const lookup = vi
      .spyOn(db.event, method)
      .mockRejectedValueOnce(new Error(`lookup failed for ${SECRET}`));
    const result = await run();
    expect(result === null || result === "en-US").toBe(true);
    expect(error).not.toHaveBeenCalled();
    const lines = warn.mock.calls.map((call) => JSON.parse(String(call[0])));
    expect(lines).toEqual([
      expect.objectContaining({
        level: "warn",
        message: "i18n.locale_fallback",
        meta: expect.objectContaining({ source, error: "Error" }),
      }),
    ]);
    expect(lines[0].meta.frames.length).toBeGreaterThan(0);
    for (const fragment of SECRET.split(" ")) {
      expect(JSON.stringify(warn.mock.calls)).not.toContain(fragment);
    }
    lookup.mockRestore();
    error.mockRestore();
    warn.mockRestore();
  });
});
