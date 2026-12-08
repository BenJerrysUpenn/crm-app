import { calendarDaysBetween } from "@/lib/dateFormat";
import type { Stage } from "@/lib/stages";
import type { Deal } from "@/lib/types";
import { addDays } from "../time-app/lib/coverage";

// Snoozing an Open or Sent Quote deal (withers-ventures-home #777, #783): a
// period of no communication on one deal until its wake date. The database
// keeps the rule (Catering-Manager migrations 032 and 033: snooze_deal and
// wake_deal write it, and triggers end a snooze when a message is filed under
// the deal or its stage changes); this file is only what the board shows.
//
// A deal is asleep while it is in a snoozable stage and its wake date
// (deals.snoozed_until, an Eastern calendar date) is after today in Eastern:
// the same sentence as snooze_asleep(stage, snoozed_until) in the database,
// which every database function asks, and SNOOZE_STAGES is the board's copy
// of snoozable_stages(). The board keeps this copy because it decides from rows it
// has already read, on every render, with no round trip; if the rule changes
// (a wake time of day, say), change both. Nothing runs at
// midnight: from its wake date on the deal simply reads as awake, and the
// stale date stays on the row until the next snooze overwrites it.

type Snoozable = Pick<Deal, "stage" | "snoozed_until">;

/** The stages a deal can be snoozed in, each column with its own toggle. */
export const SNOOZE_STAGES: readonly Stage[] = ["Open", "Sent Quote"];

/** Can a deal in `stage` be snoozed? */
export function isSnoozeStage(stage: string): boolean {
  return (SNOOZE_STAGES as readonly string[]).includes(stage);
}

/** Is the deal snoozed on `todayYmd` (Eastern YYYY-MM-DD)? */
export function isSnoozed(deal: Snoozable, todayYmd: string): boolean {
  return (
    isSnoozeStage(deal.stage) &&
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
  return addDays(todayYmd, 1);
}

/**
 * What a snoozable column (Open, Sent Quote) shows: snoozed deals are left out unless the
 * "Snoozed" toggle is on or a search is running (search still finds them),
 * and they are counted either way for the toggle's figure. `awakeCount` is
 * the column's figure in the header and in the board's "shown" total: a
 * snoozed deal is never counted as shown, even while it is on screen.
 */
export function snoozeColumnDeals<D extends Snoozable>(
  deals: D[],
  todayYmd: string,
  showSnoozed: boolean,
  searching: boolean,
): { shown: D[]; snoozedCount: number; awakeCount: number } {
  const awake = deals.filter((d) => !isSnoozed(d, todayYmd));
  const snoozedCount = deals.length - awake.length;
  const shown = showSnoozed || searching ? deals : awake;
  return { shown, snoozedCount, awakeCount: awake.length };
}
