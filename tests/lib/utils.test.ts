import { describe, it, expect } from "vitest";
import { tzLocalToUtc } from "@/lib/utils";

describe("tzLocalToUtc", () => {
  it("America/New_York (UTC-5 in December): '2026-12-01T19:00' → '2026-12-02T00:00:00.000Z'", () => {
    const result = tzLocalToUtc("2026-12-01T19:00", "America/New_York");
    expect(result.toISOString()).toBe("2026-12-02T00:00:00.000Z");
  });

  it("America/New_York (UTC-4 in July): '2026-07-04T19:00' → '2026-07-04T23:00:00.000Z'", () => {
    const result = tzLocalToUtc("2026-07-04T19:00", "America/New_York");
    expect(result.toISOString()).toBe("2026-07-04T23:00:00.000Z");
  });

  it("UTC timezone: '2026-01-01T12:00' → '2026-01-01T12:00:00.000Z'", () => {
    const result = tzLocalToUtc("2026-01-01T12:00", "UTC");
    expect(result.toISOString()).toBe("2026-01-01T12:00:00.000Z");
  });

  it("America/Chicago (UTC-6 in December): '2026-12-01T18:00' → '2026-12-02T00:00:00.000Z'", () => {
    const result = tzLocalToUtc("2026-12-01T18:00", "America/Chicago");
    expect(result.toISOString()).toBe("2026-12-02T00:00:00.000Z");
  });

  it("Europe/London (UTC+0 in winter): '2026-01-01T12:00' → '2026-01-01T12:00:00.000Z'", () => {
    const result = tzLocalToUtc("2026-01-01T12:00", "Europe/London");
    expect(result.toISOString()).toBe("2026-01-01T12:00:00.000Z");
  });

  it("Europe/Paris (UTC+1 in winter): '2026-01-01T12:00' → '2026-01-01T11:00:00.000Z'", () => {
    const result = tzLocalToUtc("2026-01-01T12:00", "Europe/Paris");
    expect(result.toISOString()).toBe("2026-01-01T11:00:00.000Z");
  });

  it("returns a Date object (not a string)", () => {
    const result = tzLocalToUtc("2026-01-01T12:00", "UTC");
    expect(result).toBeInstanceOf(Date);
  });
});
