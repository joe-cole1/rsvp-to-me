// #984: a unit test must not fall back to English because its database double
// lacks a language lookup: `systemConfig.findUnique` for the site default
// (i18n/installation.ts) or `event.findMany` for event languages
// (i18n/event-locale.ts). English output still passes English assertions, so the
// fallback hid whether the test covered language precedence at all.
//
// A test that triggers the fallback on purpose captures console.warn with
// vi.spyOn(console, "warn").mockImplementation(...), as the outage tests do, which
// keeps those lines away from this guard.
import { afterEach, expect } from "vitest";

const FALLBACK = '"message":"i18n.locale_fallback"';
let fallbacks: string[] = [];

// Assigned directly (not stubbed), so restoring spies and globals keeps the guard.
const consoleWarn = console.warn;
console.warn = (...args: unknown[]) => {
  if (typeof args[0] === "string" && args[0].includes(FALLBACK)) {
    fallbacks.push(JSON.parse(args[0]).meta?.source ?? "unknown");
  }
  consoleWarn.apply(console, args);
};

/** The fallback sources logged since the last check, which are then cleared. */
export function takeLocaleFallbacks(): string[] {
  const seen = fallbacks;
  fallbacks = [];
  return seen;
}

afterEach(() => {
  expect(
    takeLocaleFallbacks(),
    "A language lookup fell back to English: give this test's @/lib/db mock " +
      "systemConfig.findUnique and event.findMany (#984)"
  ).toEqual([]);
});
