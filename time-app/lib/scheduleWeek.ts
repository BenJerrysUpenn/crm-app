// The schedule week (withers-ventures-home #905). A schedule week runs Monday
// to Sunday, the same week as payroll's overtime weeks (the pay period is two
// of them, Monday through Sunday, lib/payroll/window.ts). Until 2026-12 the
// Schedule page ran Sunday to Saturday, so a payroll week could pass 40 hours
// while each schedule week looked fine.
//
// Dates are "YYYY-MM-DD" calendar days, read through UTC noon so no local
// clock moves them. The Metrics cards keep their own Sunday-to-Saturday weeks
// (lib/metrics/dates.ts); nothing here changes them.

const TZ = "America/New_York";

/** Short weekday names, indexed as Date#getUTCDay (0 = Sunday). */
const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function addDays(day: string, n: number): string {
  const x = new Date(`${day}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}

/** Today's date in New York, "YYYY-MM-DD". */
export function todayNY(now: Date = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: TZ });
}

/**
 * The Monday of the Monday-to-Sunday week holding `day`, or holding today in
 * New York when no day is given. Any date works, so an old `?week=` link that
 * names a Sunday lands on the week that Sunday ends.
 */
export function mondayOf(day?: string, now: Date = new Date()): string {
  const d = day ?? todayNY(now);
  const dow = new Date(`${d}T12:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(d, -((dow + 6) % 7));
}

/** "Mon" … "Sun" for a calendar day. */
export function shortWeekday(day: string): string {
  return SHORT_DAYS[new Date(`${day}T12:00:00Z`).getUTCDay()];
}
