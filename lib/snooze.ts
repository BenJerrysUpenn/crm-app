import { calendarDaysBetween } from "@/lib/dateFormat";
import type { Deal } from "@/lib/types";

// Snoozing an Open deal (withers-ventures-home #777): a period of no
// communication on one deal until its wake date. The database keeps the rule
// (Catering-Manager migration 032: its snooze_deal and wake_deal functions
// write it, and its triggers end a snooze when a message is filed under the
// deal or the deal leaves Open); this file is only what the board shows.
//
// A deal is asleep while it is Open and its wake date (deals.snoozed_until,
// an Eastern calendar date) is after today in Eastern. Nothing runs at
// midnight: from its wake date on the deal simply reads as awake, and the
// stale date stays on the row until the next snooze overwrites it.

type Snoozable = Pick<Deal, "stage" | "snoozed_until">;

/** Is the deal snoozed on `todayYmd` (Eastern YYYY-MM-DD)? */
export function isSnoozed(deal: Snoozable, todayYmd: string): boolean {
  return (
    deal.stage === "Open" &&
    deal.snoozed_until != null &&
    deal.snoozed_until > todayYmd
  );
}

function plural(n: number, unit: string): string {
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

/**
 * The low-precision countdown on a snoozed card: days up to 13, then weeks
 * up to 8, then months, then years ("Wakes 3 days", "Wakes 2 weeks").
 */
export function wakeCountdown(wakeYmd: string, todayYmd: string): string {
  const days = calendarDaysBetween(todayYmd, wakeYmd);
  if (days <= 0) return "Wakes today";
  if (days < 14) return `Wakes ${plural(days, "day")}`;
  if (days < 60) return `Wakes ${plural(Math.round(days / 7), "week")}`;
  if (days < 335) return `Wakes ${plural(Math.round(days / 30.44), "month")}`;
  return `Wakes ${plural(Math.max(1, Math.round(days / 365)), "year")}`;
}

/** The earliest wake date a snooze may take: tomorrow, in Eastern. */
export function earliestWakeDate(todayYmd: string): string {
  const next = new Date(Date.parse(todayYmd + "T00:00:00Z") + 24 * 60 * 60 * 1000);
  return next.toISOString().slice(0, 10);
}

/**
 * What the Open column shows: snoozed deals are left out unless the
 * "Snoozed" toggle is on or a search is running (search still finds them),
 * and they are counted either way for the toggle's figure.
 */
export function openColumnDeals<D extends Snoozable>(
  deals: D[],
  todayYmd: string,
  showSnoozed: boolean,
  searching: boolean,
): { shown: D[]; snoozedCount: number } {
  const snoozedCount = deals.filter((d) => isSnoozed(d, todayYmd)).length;
  const shown =
    showSnoozed || searching ? deals : deals.filter((d) => !isSnoozed(d, todayYmd));
  return { shown, snoozedCount };
}
