// #984 (QC audit #977, task 782f0fbb): passing unit runs logged 213 language
// fallback warnings in 29 files.
//
// Root cause: those tests' Prisma doubles lacked `systemConfig.findUnique` or
// `event.findMany`, so every site or event language lookup threw and fell back to
// English. The English output matched the assertions anyway, so the tests ran the
// outage path by accident and never covered language precedence.
//
// Fix: the doubles now answer both lookups like production, and a unit setup file
// (tests/unit-locale-fallback-guard.ts) fails any test that logs an accidental
// fallback. This file checks the guard itself.
import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ findUnique: vi.fn(), findMany: vi.fn() }));
vi.mock("@/lib/db", () => ({
  db: { systemConfig: { findUnique: m.findUnique }, event: { findMany: m.findMany } },
}));

import { takeLocaleFallbacks } from "@/tests/unit-locale-fallback-guard";
import { getInstallationLocale } from "@/i18n/installation";
import { eventFallbackLocales } from "@/i18n/event-locale";

describe("#984 locale fallback guard", () => {
  it("records an accidental fallback from a mock missing a language lookup", async () => {
    m.findUnique.mockRejectedValue(new TypeError("findUnique is not a function"));
    m.findMany.mockRejectedValue(new TypeError("findMany is not a function"));
    // console.warn is not captured here, so the guard sees (and prints) both lines.

    const localeFor = await eventFallbackLocales(["event-1"]);

    expect(localeFor("event-1")).toBe("en-US");
    expect(takeLocaleFallbacks().sort()).toEqual(["events", "installation"]);
  });

  it("stays quiet when the lookups answer like production", async () => {
    m.findUnique.mockResolvedValue({ value: "de-DE" });
    m.findMany.mockResolvedValue([{ id: "event-1", uiLocale: "es-ES" }]);

    const localeFor = await eventFallbackLocales(["event-1", "event-2"]);

    expect([localeFor("event-1"), localeFor("event-2")]).toEqual(["es-ES", "de-DE"]);
    expect(takeLocaleFallbacks()).toEqual([]);
  });

  it("leaves a deliberate outage test that captures console.warn alone", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    m.findUnique.mockRejectedValue(new Error("database unavailable"));

    expect(await getInstallationLocale()).toBe("en-US");

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"i18n.locale_fallback"'));
    expect(takeLocaleFallbacks()).toEqual([]);
    warn.mockRestore();
  });
});
