/** Seasonal entries nearest the current month first, then year-round ones by name. */
export function sortBySeason<
  T extends { month?: number | null; seasonal?: boolean | null; name: string },
>(presets: T[], now = new Date()): T[] {
  const currentMonth = now.getMonth() + 1;
  return [...presets].sort((a, b) => {
    const aSeasonal = !!(a.seasonal && a.month != null);
    const bSeasonal = !!(b.seasonal && b.month != null);
    if (aSeasonal && !bSeasonal) return -1;
    if (!aSeasonal && bSeasonal) return 1;
    if (aSeasonal && bSeasonal) {
      const aDist = (a.month! - currentMonth + 12) % 12;
      const bDist = (b.month! - currentMonth + 12) % 12;
      if (aDist !== bDist) return aDist - bDist;
    }
    return a.name.localeCompare(b.name);
  });
}
