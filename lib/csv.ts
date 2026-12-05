// Shared helpers for the host CSV exports (guests.csv, questionnaire.csv).

/**
 * One quoted CSV cell. SEC-16: spreadsheet apps evaluate any cell that begins
 * with = + - @ (or a leading tab/CR) as a formula, even when it is quoted, and
 * guest-supplied text reaches these exports. Such cells get a leading single
 * quote before the value is quoted.
 */
export function csvCell(value: string): string {
  const neutralized = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

/** `YYYY-MM-DD HH:MM:SS` (24-hour) wall-clock time in `timeZone`; empty for no date. */
export function formatCsvTimestamp(date: Date | null, timeZone: string): string {
  if (!date) return "";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
}
