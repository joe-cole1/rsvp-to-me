/**
 * Time zones offered on the new-event form. Each value is an IANA zone ID; the
 * runtime's time zone data owns its offsets and clock-change rules, so this list
 * only chooses which zones to offer and how to name them. The first entry is the
 * menu's default.
 *
 * Order: US zones east to west, then the Canadian provinces that stopped seasonal
 * clock changes in 2026 and so no longer match a US zone (#1035), east to west,
 * then other regions.
 */
export const EVENT_TIMEZONE_OPTIONS = [
  { value: "America/New_York", labelKey: "Ui.Dashboard.easternEt" },
  { value: "America/Chicago", labelKey: "Ui.Dashboard.centralCt" },
  { value: "America/Denver", labelKey: "Ui.Dashboard.mountainMt" },
  { value: "America/Los_Angeles", labelKey: "Ui.Dashboard.pacificPt" },
  { value: "America/Anchorage", labelKey: "Ui.Dashboard.alaskaAkt" },
  { value: "Pacific/Honolulu", labelKey: "Ui.Dashboard.hawaiiHst" },
  { value: "America/Winnipeg", labelKey: "Ui.Dashboard.manitoba" },
  { value: "America/Edmonton", labelKey: "Ui.Dashboard.alberta" },
  { value: "America/Vancouver", labelKey: "Ui.Dashboard.britishColumbia" },
  { value: "Europe/London", labelKey: "Ui.Dashboard.londonGmtBst" },
  { value: "Europe/Paris", labelKey: "Ui.Dashboard.parisCet" },
  { value: "Asia/Tokyo", labelKey: "Ui.Dashboard.tokyoJst" },
  { value: "Australia/Sydney", labelKey: "Ui.Dashboard.sydneyAest" },
] as const satisfies readonly { value: string; labelKey: `Ui.Dashboard.${string}` }[];
