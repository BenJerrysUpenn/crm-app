// The schedule week (withers-ventures-home #905). A schedule week runs Monday
// to Sunday, the same week as payroll's overtime weeks (the pay period is two
// of them, Monday through Sunday, lib/payroll/window.ts). Until 2026-12 the
// Schedule page ran Sunday to Saturday, so a payroll week could pass 40 hours
// while each schedule week looked fine.
//
// Dates are "YYYY-MM-DD" calendar days, read in UTC (lib/coverage.ts) so no local
// clock moves them. The Metrics cards keep their own Sunday-to-Saturday weeks
// (lib/metrics/dates.ts); nothing here changes them.

import { addDays, weekdayOf } from "./coverage.ts";
import { nyToday } from "./metrics/dates.ts";

/** Short weekday names, indexed as Date#getUTCDay (0 = Sunday). */
const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * The Monday of the Monday-to-Sunday week holding `day`, or holding today in
 * New York when no day is given. Any date works, so an old `?week=` link that
 * names a Sunday lands on the week that Sunday ends.
 */
export function mondayOf(day?: string, now: Date = new Date()): string {
  const d = day ?? nyToday(now);
  return addDays(d, -((weekdayOf(d) + 6) % 7)); // weekdayOf: 0 = Sunday
}

/** "Mon" … "Sun" for a calendar day. */
export function shortWeekday(day: string): string {
  return SHORT_DAYS[weekdayOf(day)];
}
