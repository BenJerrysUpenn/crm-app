// Weekly availability repeats until a date, not forever (bj-finance #754,
// migration 48). The owner's words: "availability needs repeat until rather
// than repeat forever."
//
//   * Saving a weekly block ("Repeats every …") needs a repeat-until date. The
//     editor fills in three months from the day clicked; the person can move it.
//   * The date is inclusive: a weekly row speaks for that date and stops after
//     it (resolveDay in lib/availabilityCheck.ts, which every reader goes
//     through: the save and auto-fill checks, the schedule grid cells, the
//     team grid; and weeklyRowApplies below for the person's own calendar).
//   * It starts on the day it was added to (repeat_from, migration 64): "every
//     Mon" added on a Monday three weeks out leaves the Mondays before it alone.
//     Rows saved before migration 64 have none: resolveDay starts them on the
//     day they were saved, the person's own calendar gives them no start.
//   * Rows saved before migration 48 have none and stay open-ended until the
//     person saves them again.
//
// Pure, so the browser and `node --test` can both use it.

import { addMonths } from "./holidays.ts";

/** How far ahead the editor's repeat-until date starts. */
export const REPEAT_UNTIL_DEFAULT_MONTHS = 3;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/**
 * The editor's starting repeat-until date: three months from `from`, the day
 * the block starts. A day the target month does not have is the month's last day: Nov 30
 * + 3 months is Feb 28 (or 29).
 */
export function defaultRepeatUntil(from: string): string {
  return addMonths(from, REPEAT_UNTIL_DEFAULT_MONTHS);
}

export const REPEAT_UNTIL_REQUIRED = "Pick the last date this repeats until.";
export const REPEAT_UNTIL_PAST = "The repeat-until date can't be in the past.";

/**
 * The repeat-until date a save of weekly availability carries, checked:
 * present, a real calendar date, and not before `today` (New York).
 */
export function parseRepeatUntil(value: unknown, today: string): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof value !== "string" || value.trim() === "") return { ok: false, error: REPEAT_UNTIL_REQUIRED };
  const v = value.trim();
  if (!isRealDate(v)) return { ok: false, error: REPEAT_UNTIL_REQUIRED };
  if (v < today) return { ok: false, error: REPEAT_UNTIL_PAST };
  return { ok: true, value: v };
}

export const REPEAT_FROM_INVALID = "The day this starts isn't a real date.";
export const REPEAT_FROM_AFTER_UNTIL = "The repeat-until date can't be before the day it starts.";

/**
 * The dates a weekly block is saved with, checked together: parseRepeatUntil
 * for the last, and a first that is a real date no later than it. With no first
 * date the row carries none and starts on the day it is saved. A past first
 * date is allowed: undoing a removal puts a block back as it was.
 */
export function parseRepeatDates(
  { repeat_from, repeat_until }: { repeat_from?: unknown; repeat_until?: unknown },
  today: string,
): { ok: true; value: { repeat_from?: string; repeat_until: string } } | { ok: false; error: string } {
  const until = parseRepeatUntil(repeat_until, today);
  if (!until.ok) return until;
  if (repeat_from === null || repeat_from === undefined) return { ok: true, value: { repeat_until: until.value } };
  if (typeof repeat_from !== "string" || !isRealDate(repeat_from)) return { ok: false, error: REPEAT_FROM_INVALID };
  if (repeat_from > until.value) return { ok: false, error: REPEAT_FROM_AFTER_UNTIL };
  return { ok: true, value: { repeat_from, repeat_until: until.value } };
}

/**
 * Does a weekly row speak for `date` on the person's own calendar? It must be
 * that weekday, not before its repeat_from date and not past its repeat-until
 * date. (A row with no repeat_from shows on every matching date before its end,
 * before its created_at too.)
 */
export function weeklyRowApplies(row: { weekday: number | null } & RepeatDates, date: string, weekday: number): boolean {
  return row.weekday === weekday && repeatsOn(row, date);
}

/** The first and last dates (yyyy-mm-dd) a weekly row applies. One it lacks leaves that end open. */
type RepeatDates = { repeat_from?: string | null; repeat_until?: string | null };

/**
 * Is `date` (yyyy-mm-dd) within a weekly row's dates, both ends inclusive? The
 * one statement of that rule, for the calendar above and resolveDay in
 * lib/availabilityCheck.ts.
 */
export function repeatsOn({ repeat_from, repeat_until }: RepeatDates, date: string): boolean {
  return (!repeat_from || date >= repeat_from) && (!repeat_until || date <= repeat_until.slice(0, 10));
}

/** "Mon, Jan 19" for a yyyy-mm-dd date: the short form of the calendar and the schedulers' 8pm email. */
export function shortDate(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

/**
 * True for the error PostgREST gives when availability has no repeat_until or
 * repeat_from column yet (migration 48 or 64 not applied): a save carrying one
 * is refused with a message saying so, never saved without its dates.
 */
export function missingRepeatColumn(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  return (error.code === "PGRST204" || error.code === "42703") && /repeat_(until|from)/.test(error.message ?? "");
}

export const REPEAT_UNTIL_NOT_READY =
  "Weekly availability can't be saved until a database update (migrations 48 and 64) is applied. Ask a manager.";
