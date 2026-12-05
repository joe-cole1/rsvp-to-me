import { describe, expect, it } from "vitest";
import { csvCell, formatCsvTimestamp } from "@/lib/csv";

describe("csvCell", () => {
  it("quotes a value and doubles embedded quotes", () => {
    expect(csvCell('Pat "PJ" Jones, Jr.')).toBe('"Pat ""PJ"" Jones, Jr."');
  });

  it.each(["=SUM(A1)", "+1", "-1", "@cmd", "\tTab", "\rReturn"])(
    "neutralizes a cell that a spreadsheet would read as a formula: %j",
    (value) => {
      expect(csvCell(value)).toBe(`"'${value}"`);
    }
  );

  it("leaves ordinary text and inner formula characters alone", () => {
    expect(csvCell("Pat = guest")).toBe('"Pat = guest"');
    expect(csvCell("")).toBe('""');
  });
});

describe("formatCsvTimestamp", () => {
  const date = new Date("2026-03-08T07:05:09Z");

  it("formats the wall-clock time in the event's time zone, 24-hour", () => {
    expect(formatCsvTimestamp(date, "UTC")).toBe("2026-03-08 07:05:09");
    expect(formatCsvTimestamp(date, "America/New_York")).toBe("2026-03-08 03:05:09");
    expect(formatCsvTimestamp(new Date("2026-03-08T23:30:00Z"), "Asia/Tokyo")).toBe(
      "2026-03-09 08:30:00"
    );
  });

  it("returns an empty cell for no date", () => {
    expect(formatCsvTimestamp(null, "UTC")).toBe("");
  });
});
