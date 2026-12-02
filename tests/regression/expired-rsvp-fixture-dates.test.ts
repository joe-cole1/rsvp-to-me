// Expired RSVP fixture dates (task f3ab6680).
//
// Root cause: RSVP action tests described an upcoming event with a fixed
// `startAt` of 2026-12-01T20:00Z. Once that time passed, addRSVP/updateRSVP
// correctly answered "RSVPs are closed because this event has started" and 23
// unit tests failed on every branch, with no code change.
//
// Fix: those fixtures use `daysFromNow()`. This guard keeps tests that drive the
// time-gated RSVP actions free of dates that change meaning as time passes: a
// literal event start or RSVP deadline must be clearly historical (before 2025,
// a deliberate "started" or "closed" case) or never reached (2090 or later).
// The rule doesn't read the clock, so it flags a near date before it expires.

import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { daysFromNow } from "../helpers/dates";

const ROOT = path.resolve(__dirname, "..", "..");
const TESTS = path.join(ROOT, "tests");
const HISTORICAL = Date.UTC(2025, 0, 1);
const NEVER_REACHED = Date.UTC(2090, 0, 1);
const RSVP_ACTION_CALL = /\b(addRSVP|updateRSVP)\(/;
const LITERAL_DATE = /\b(startAt|rsvpDeadline)\s*:\s*new Date\(\s*["'`]([^"'`]+)["'`]\s*\)/g;

function testFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : testFiles(full);
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("RSVP fixture dates", () => {
  it("daysFromNow stays ahead of any clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2040-06-01T00:00:00Z"));
    expect(daysFromNow(30).getTime()).toBeGreaterThan(Date.now());
    expect(daysFromNow(-1).getTime()).toBeLessThan(Date.now());
  });

  it("tests of the RSVP actions don't use fixed dates that expire", () => {
    const offenders: string[] = [];
    let checkedFiles = 0;

    for (const file of testFiles(TESTS)) {
      const source = fs.readFileSync(file, "utf8");
      if (!RSVP_ACTION_CALL.test(source)) continue;
      checkedFiles += 1;
      for (const match of source.matchAll(LITERAL_DATE)) {
        const time = Date.parse(match[2]);
        if (Number.isNaN(time) || time < HISTORICAL || time >= NEVER_REACHED) continue;
        const line = source.slice(0, match.index).split("\n").length;
        offenders.push(`${path.relative(ROOT, file)}:${line} ${match[1]} ${match[2]}`);
      }
    }

    expect(checkedFiles).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  });
});
