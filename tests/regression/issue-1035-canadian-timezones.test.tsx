// @vitest-environment jsdom
// #1035 root cause: the new-event timezone menu offered only US zones for North
// America. British Columbia, Alberta and Manitoba stopped seasonal clock changes in
// 2026, so no offered zone matched their year-round offset: a BC host who chose
// "Pacific (PT)" stored winter events an hour late, and calendar files and reminders
// followed that time. The runtime's time zone data (2026e in Node 26.14.0) already
// models these provinces, so the menu now offers their IANA zones. The offset cases
// fail on a runtime whose time zone data predates these changes, which would show
// these provinces' winter events an hour off.
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "@/tests/components/render";
import { locales, type Locale } from "@/i18n/config";
import { EVENT_TIMEZONE_OPTIONS } from "@/lib/event-timezones";
import { tzLocalToUtc } from "@/lib/utils";

const m = vi.hoisted(() => ({ locale: "en-US" as string }));

vi.mock("@/i18n/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/i18n/server")>();
  return {
    ...actual,
    getRequestLocale: async () => m.locale,
    getBrowserLocale: async () => null,
    getRequestTranslator: async () => actual.getTranslator(m.locale as Locale),
  };
});
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
vi.mock("@/lib/session-user", () => ({
  getSessionUser: async () => ({
    id: "host-1",
    email: "host@example.test",
    name: "Host",
    avatarUrl: null,
    preferredLocale: null,
    role: "HOST",
  }),
}));
vi.mock("@/app/actions/createEvent", () => ({ createEvent: vi.fn() }));
vi.mock("@/components/ui/CaptchaForm", () => ({
  CaptchaForm: ({ children }: { children: React.ReactNode }) => <form>{children}</form>,
}));
vi.mock("@/components/event/LocationSelector", () => ({ default: () => null }));
vi.mock("@/components/dashboard/NewEventOptionsSection", () => ({
  NewEventOptionsSection: () => null,
}));

import NewEventPage from "@/app/(app)/dashboard/events/new/page";

const CANADIAN_ZONES = ["America/Winnipeg", "America/Edmonton", "America/Vancouver"];

type Catalog = { [key: string]: string | Catalog };
function ownMessage(locale: string, key: string): string | undefined {
  const file = path.join(process.cwd(), "messages", `${locale}.json`);
  let node: string | Catalog | undefined = JSON.parse(fs.readFileSync(file, "utf8")) as Catalog;
  for (const part of key.split(".")) {
    node = typeof node === "object" ? node[part] : undefined;
  }
  return typeof node === "string" ? node : undefined;
}

/** The wall-clock hour and minute of `date` in `timeZone`. */
function wallClock(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  }).formatToParts(date);
  const value = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { hour: value("hour"), minute: value("minute") };
}

beforeEach(() => {
  m.locale = "en-US";
});

describe("#1035 new-event timezone menu", () => {
  it.each(Object.keys(locales))(
    "offers British Columbia, Alberta and Manitoba with %s labels",
    async (locale) => {
      m.locale = locale;
      const { container } = render(await NewEventPage());
      const select = container.querySelector<HTMLSelectElement>('select[name="timezone"]');
      expect(select).not.toBeNull();
      const options = [...select!.options].map((o) => ({ value: o.value, text: o.text }));

      expect(options.map((o) => o.value)).toEqual(EVENT_TIMEZONE_OPTIONS.map((o) => o.value));
      expect(options.map((o) => o.value)).toEqual(expect.arrayContaining(CANADIAN_ZONES));
      for (const { value, labelKey } of EVENT_TIMEZONE_OPTIONS) {
        const label = ownMessage(locale, labelKey);
        expect(label, `${locale} ${labelKey}`).toBeTruthy();
        expect(options.find((o) => o.value === value)?.text).toBe(label);
      }
    }
  );

  it("keeps New York as the default and offers each zone once", () => {
    const values = EVENT_TIMEZONE_OPTIONS.map((o) => o.value);
    expect(values[0]).toBe("America/New_York");
    expect(new Set(values).size).toBe(values.length);
  });

  it.each(EVENT_TIMEZONE_OPTIONS.map((o) => o.value))("%s is a zone the runtime knows", (zone) => {
    expect(() => new Intl.DateTimeFormat("en-US", { timeZone: zone })).not.toThrow();
  });
});

describe("#1035 provinces keep one offset all year", () => {
  // Wall-clock 7 PM on a winter and a summer evening, stored as UTC.
  it.each([
    ["America/Vancouver", "2026-12-21T02:00:00.000Z", "2027-07-16T02:00:00.000Z"], // UTC−7
    ["America/Edmonton", "2026-12-21T01:00:00.000Z", "2027-07-16T01:00:00.000Z"], // UTC−6
    ["America/Winnipeg", "2026-12-21T00:00:00.000Z", "2027-07-16T00:00:00.000Z"], // UTC−5
  ])("%s stores 7 PM at the same offset in winter and summer", (zone, winter, summer) => {
    const dec = tzLocalToUtc("2026-12-20T19:00", zone);
    const jul = tzLocalToUtc("2027-07-15T19:00", zone);
    expect(dec.toISOString()).toBe(winter);
    expect(jul.toISOString()).toBe(summer);
    expect(wallClock(dec, zone)).toEqual({ hour: 19, minute: 0 });
    expect(wallClock(jul, zone)).toEqual({ hour: 19, minute: 0 });
  });

  it.each([
    ["America/Los_Angeles", "America/Vancouver"],
    ["America/Denver", "America/Edmonton"],
    ["America/Chicago", "America/Winnipeg"],
  ])("the US zone %s still falls back in winter, unlike %s", (usZone, canadianZone) => {
    const us = tzLocalToUtc("2026-12-20T19:00", usZone);
    const canada = tzLocalToUtc("2026-12-20T19:00", canadianZone);
    expect(us.getTime() - canada.getTime()).toBe(60 * 60 * 1000);
  });
});
