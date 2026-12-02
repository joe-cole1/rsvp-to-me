const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A time relative to now. Use it for fixtures whose meaning depends on the
 * clock ("an upcoming event", "an open deadline"): a fixed calendar date
 * silently turns into the past and changes what the code under test does.
 */
export function daysFromNow(days: number): Date {
  return new Date(Date.now() + days * DAY_MS);
}
