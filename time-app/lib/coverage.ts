// Store-hours coverage: does the published schedule put somebody in the store
// for every staffed hour?
//
// Two windows (ruled by the owner 2026-10-19, bj-finance #742):
//   Open hours     when customers can buy: store_hours, its seasons and
//                  store_hours_exceptions (resolveOpenWindow).
//   Staffed hours  the open hours widened by the open-up minutes before and
//                  the close-down minutes after, the control-board values in
//                  force on the date (staffedWindow). Coverage is measured
//                  against these.
//
// This module is deliberately pure and dependency-free (no supabase, no React,
// no next) so it can be unit tested directly with `node --test`. Callers hand
// it plain rows; it hands back gaps.
//
// Everything here is America/New_York wall-clock. Shifts are stored as UTC
// instants, so the only timezone work is converting an instant to a NY date
// plus a minute-of-day (nyWallClock; nyInputToIso converts a NY datetime-local
// value back to an instant through it) — after that it is integer arithmetic, which is what
// makes the DST weekends behave. On the fall-back day a 00:00–06:00 shift is
// seven real hours but still covers wall-clock 00:00–06:00; on the
// spring-forward day the same shift is five real hours and still covers
// wall-clock 00:00–06:00. Opening hours are written in wall clock, so wall
// clock is the right unit to compare them in.

export const COVERAGE_TZ = "America/New_York";

/**
 * One row of the weekly pattern. weekday: 0 = Sunday … 6 = Saturday.
 *
 * `effective_from` marks a row of a store-hours SEASON (public.
 * store_hours_seasons, migration 47; bj-finance #742): from that date it is
 * the row for its weekday, until a later season's. A row with no date is the
 * standing pattern (public.store_hours) and applies before the first season,
 * so a reader that passes no season rows gets the standing pattern alone.
 */
export type StoreHoursRow = {
  weekday: number;
  is_closed: boolean;
  opens: string | null;
  closes: string | null;
  effective_from?: string | null;
};

/**
 * The row in force for `date`'s weekday: the season row with the latest
 * effective_from on or before the date, else the standing row, else none.
 */
export function storeHoursFor<R extends StoreHoursRow>(date: string, storeHours: R[]): R | undefined {
  const weekday = weekdayOf(date);
  let best: R | undefined;
  for (const r of storeHours) {
    if (r.weekday !== weekday) continue;
    const from = r.effective_from ?? null;
    if (from != null && from > date) continue;
    const bestFrom = best?.effective_from ?? null;
    if (!best || (from != null && (bestFrom == null || from > bestFrom))) best = r;
  }
  return best;
}

/** A one-off date: a holiday closure or special hours. */
export type StoreHoursException = {
  date: string; // YYYY-MM-DD
  label?: string | null;
  is_closed: boolean;
  opens?: string | null;
  closes?: string | null;
};

/**
 * A stretch of dates the store is shut for, taken from a schedule annotation
 * with business_closed = true. Both ends are inclusive.
 */
export type ClosedDateRange = {
  start_date: string; // YYYY-MM-DD
  end_date: string; // YYYY-MM-DD, inclusive
  title?: string | null;
};

/** Just enough of a shift_types row to decide whether a shift covers. */
export type ShiftTypeCoverage = { name: string; in_store: boolean };

/** Just enough of a shifts row to place it on the clock. */
export type CoverageShift = {
  starts_at: string; // ISO timestamptz
  ends_at: string; // ISO timestamptz
  employee_id: string | null;
  position?: string | null;
};

/** An uncovered stretch inside a day's staffed hours. Times are NY "HH:MM". */
export type CoverageGap = { date: string; from: string; to: string };

/** A day in the week whose store hours nobody has set yet. */
export type HoursNotSetDay = { date: string; weekday: number };

export type CoverageResult = {
  gaps: CoverageGap[];
  hoursNotSet: HoursNotSetDay[];
  /**
   * Open days checked against open hours only, because the open-up or
   * close-down minutes in force that day are not set on the Targets tab.
   */
  staffingNotSet: string[];
};

/**
 * What the store is doing on a given date.
 *  - "open"   — trading between `opens` and `closes` (minutes past midnight).
 *  - "closed" — shut all day; nothing to cover.
 *  - "unset"  — nobody has told us. Distinct from closed: we cannot judge
 *               coverage, so we nag instead of blocking.
 */
export type OpenWindow =
  | { state: "open"; opens: number; closes: number; source: "weekday" | "exception"; label?: string | null }
  | { state: "closed"; source: "weekday" | "exception" | "annotation"; label?: string | null }
  | { state: "unset" };

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// ---------------------------------------------------------------------------
// Date and time helpers. All date strings are YYYY-MM-DD; all times of day are
// minutes past local midnight (0 … 1440).
// ---------------------------------------------------------------------------

/** Shift a YYYY-MM-DD date string by whole days. */
export function addDays(date: string, n: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday, for a YYYY-MM-DD date string. */
export function weekdayOf(date: string): number {
  return new Date(date + "T00:00:00Z").getUTCDay();
}

/** The seven YYYY-MM-DD dates of the week beginning `weekStart`. */
export function weekDates(weekStart: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
}

/**
 * Postgres `time` ("09:00", "09:00:00", "09:00:00.5") to minutes past midnight.
 * Returns null for anything unparseable, including null itself.
 */
export function parseTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const m = /^(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(value.trim());
  if (!m) return null;
  const hours = Number(m[1]);
  const minutes = Number(m[2]);
  if (hours > 24 || minutes > 59) return null;
  const total = hours * 60 + minutes;
  return total > 1440 ? null : total;
}

/** Minutes past midnight back to "HH:MM". */
export function formatMinutes(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const hh = String(Math.floor(m / 60)).padStart(2, "0");
  const mm = String(m % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

const NY_PARTS = new Intl.DateTimeFormat("en-CA", {
  timeZone: COVERAGE_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/**
 * An instant (ISO string) as New York wall clock: which local date it lands on
 * and how many minutes past local midnight it is. This is the one place the
 * module touches a timezone database.
 */
export function nyWallClock(iso: string): { date: string; minutes: number } {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) throw new Error(`coverage: invalid timestamp ${JSON.stringify(iso)}`);
  const parts = NY_PARTS.formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  // Some ICU builds render local midnight as hour 24; normalise it to 0.
  const hour = Number(get("hour")) % 24;
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: hour * 60 + Number(get("minute")),
  };
}

/**
 * A New York datetime-local value ("2026-09-15T11:00") as an ISO instant, for
 * writing a shift or a fixed punch. Whatever time zone the browser is in, the
 * value means New York wall clock, the clock the store runs on. Null when the
 * value is not a datetime-local.
 */
export function nyInputToIso(local: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null;
  const asUtc = Date.parse(`${local}:00Z`);
  if (Number.isNaN(asUtc)) return null;
  // New York's offset at an instant, as wall clock minus UTC.
  const offsetAt = (ms: number) => {
    const wall = nyWallClock(new Date(ms).toISOString());
    return Date.parse(`${wall.date}T${formatMinutes(wall.minutes)}:00Z`) - ms;
  };
  let ms = asUtc - offsetAt(asUtc);
  ms = asUtc - offsetAt(ms); // once more, for a value near a DST change
  return new Date(ms).toISOString();
}

/** An instant as a New York datetime-local value, whatever time zone the browser is in. */
export function nyInput(iso: string): string {
  const wall = nyWallClock(iso);
  return `${wall.date}T${formatMinutes(wall.minutes)}`;
}

// ---------------------------------------------------------------------------
// Opening hours
// ---------------------------------------------------------------------------

/**
 * Resolve what the store is doing on one date.
 *
 * Precedence, highest first:
 *
 *  1. A "Business closed" schedule annotation covering the date. This wins over
 *     everything, including a store_hours_exceptions row carrying special
 *     hours: if a manager has written "Closed" across the date on the board, we
 *     take them at their word rather than trying to reconcile two sources that
 *     disagree. A date is closed if EITHER the annotation says so OR an
 *     exception row says so. It also beats "hours not set" — an annotated
 *     closure is an answer, so the day is not reported as missing hours.
 *  2. An exception row for that date — closed, or the special hours it carries.
 *  3. The weekday pattern: the season in force on the date, else the
 *     standing pattern (storeHoursFor).
 *
 * No weekday row at all means "unset", never "closed". A row that claims to be
 * open but carries unusable times is treated as unset too, because we genuinely
 * do not know the window and guessing would either hide a hole or invent one.
 */
export function resolveOpenWindow(
  date: string,
  storeHours: StoreHoursRow[],
  exceptions: StoreHoursException[],
  closedRanges: ClosedDateRange[] = [],
): OpenWindow {
  const closure = closedRanges.find((r) => r.start_date <= date && date <= r.end_date);
  if (closure) return { state: "closed", source: "annotation", label: closure.title ?? null };

  const exception = exceptions.find((e) => e.date === date);
  if (exception) {
    if (exception.is_closed) return { state: "closed", source: "exception", label: exception.label ?? null };
    const opens = parseTime(exception.opens);
    const closes = parseTime(exception.closes);
    if (opens === null || closes === null || closes <= opens) return { state: "unset" };
    return { state: "open", opens, closes, source: "exception", label: exception.label ?? null };
  }

  const row = storeHoursFor(date, storeHours);
  if (!row) return { state: "unset" };
  if (row.is_closed) return { state: "closed", source: "weekday" };
  const opens = parseTime(row.opens);
  const closes = parseTime(row.closes);
  if (opens === null || closes === null || closes <= opens) return { state: "unset" };
  return { state: "open", opens, closes, source: "weekday" };
}

// ---------------------------------------------------------------------------
// Staffed hours
// ---------------------------------------------------------------------------

/** The control-board keys (public.control_settings) holding the minutes, set by owners on the Targets tab. */
export const OPEN_UP_KEY = "staffing.open_up_minutes";
export const CLOSE_DOWN_KEY = "staffing.close_down_minutes";
export const STAFFING_KEYS: readonly string[] = [OPEN_UP_KEY, CLOSE_DOWN_KEY];

/** What a missing value is called in a note. */
export const OPEN_UP_WORDS = "open-up minutes";
export const CLOSE_DOWN_WORDS = "close-down minutes";

/**
 * Just enough of a control_settings row to say which minutes are in force.
 * A SettingRow (lib/controlBoard/settings.ts) is one; rows for other keys are
 * ignored, so a caller may hand in every board row.
 */
export type StaffingSettingRow = { id: number; key: string; value: number; effective_from: string; recorded_at: string };

export type StaffingMargins = { openUp: number | null; closeDown: number | null };

/**
 * The open-up and close-down minutes in force on `date`, null when unset.
 * In force means what the board means (inForce in lib/controlBoard/settings.ts,
 * repeated here so this file keeps importing nothing): the latest
 * effective_from on or before the date, then the later recorded_at, then the
 * higher id. A value that is not a number of minutes at or above zero is unset.
 */
export function staffingMarginsOn(date: string, rows: StaffingSettingRow[]): StaffingMargins {
  const on = (key: string): number | null => {
    let best: StaffingSettingRow | null = null;
    for (const r of rows) {
      if (r.key !== key || r.effective_from > date) continue;
      if (
        !best ||
        r.effective_from > best.effective_from ||
        (r.effective_from === best.effective_from &&
          (r.recorded_at > best.recorded_at || (r.recorded_at === best.recorded_at && r.id > best.id)))
      )
        best = r;
    }
    const v = best == null ? null : Number(best.value);
    return v != null && Number.isFinite(v) && v >= 0 ? v : null;
  };
  return { openUp: on(OPEN_UP_KEY), closeDown: on(CLOSE_DOWN_KEY) };
}

/**
 * What the store needs cover for on a date. An open day carries its staffed
 * window (`opens`, `closes`), the open hours it was widened from (`open`), and
 * which values were missing (`missing`); a missing value widens nothing, so
 * with both missing the staffed window is the open window.
 */
export type StaffedWindow =
  | {
      state: "open";
      opens: number;
      closes: number;
      open: { opens: number; closes: number };
      source: "weekday" | "exception";
      label: string | null;
      missing: string[];
    }
  | Extract<OpenWindow, { state: "closed" } | { state: "unset" }>;

/**
 * Staffed hours on `date`: the open window widened by the open-up minutes
 * before and the close-down minutes after, the values in force on the date.
 * A closed day stays closed and an unset day stays unset. The window stays
 * inside the day (00:00 to 24:00): coverage is judged one date at a time.
 * Sales projections and affordable hours keep using open hours.
 */
export function staffedWindow(date: string, open: OpenWindow, staffing: StaffingSettingRow[]): StaffedWindow {
  if (open.state !== "open") return open;
  const { openUp, closeDown } = staffingMarginsOn(date, staffing);
  const missing = [...(openUp == null ? [OPEN_UP_WORDS] : []), ...(closeDown == null ? [CLOSE_DOWN_WORDS] : [])];
  return {
    state: "open",
    opens: Math.max(0, open.opens - (openUp ?? 0)),
    closes: Math.min(1440, open.closes + (closeDown ?? 0)),
    open: { opens: open.opens, closes: open.closes },
    source: open.source,
    label: open.label ?? null,
    missing,
  };
}

// ---------------------------------------------------------------------------
// Shifts
// ---------------------------------------------------------------------------

/**
 * Does this shift put somebody behind the counter?
 *
 * Two conditions: it is assigned to a person (an open shift nobody has taken
 * covers nothing), and its position is an in-store type. A blank or unrecognised
 * position counts as in-store, matching the column's `default true` — an
 * unclassified type must never silently excuse a hole.
 */
export function shiftCovers(shift: CoverageShift, inStoreByName: Map<string, boolean>): boolean {
  if (!shift.employee_id) return false;
  const position = shift.position?.trim();
  if (!position) return true;
  const known = inStoreByName.get(position);
  return known === undefined ? true : known;
}

type DaySegment = { date: string; from: number; to: number };

/**
 * Break a shift into per-NY-date wall-clock segments. A shift that runs past
 * midnight contributes to two dates (or more, though nobody works a 48-hour
 * shift); a shift ending exactly at midnight contributes only to the day it
 * started. A shift that starts before the week and ends inside it therefore
 * still covers the part that lands in the week — the caller just has to hand
 * it in.
 *
 * Known limitation, on the fall-back morning only. 01:00–02:00 happens twice
 * that day, and a wall-clock segment cannot say which pass it means. A shift
 * from 00:00 EDT to 01:30 EST is two and a half real hours but reads here as
 * wall clock 00:00–01:30, so against a 00:00–02:00 window it reports a gap of
 * 01:30–02:00. That gap is real in wall-clock terms — those thirty minutes on
 * the second pass genuinely are unstaffed — but the same segment would be
 * produced by a shift that ended at 01:30 EDT and worked an hour less. The
 * alternative (deriving the end from elapsed minutes when the two offsets
 * differ) trades this for a worse error: it would place that shift's end at
 * wall clock 02:30 and claim cover of an hour nobody worked. Wall clock is the
 * unit opening hours are written in, so wall clock is what we compare. The shop
 * opens late morning, so the ambiguous window is never trading time anyway.
 */
export function shiftSegments(shift: CoverageShift): DaySegment[] {
  const start = nyWallClock(shift.starts_at);
  const end = nyWallClock(shift.ends_at);

  if (end.date < start.date) return []; // ends before it starts: ignore it
  if (end.date === start.date) {
    return end.minutes > start.minutes ? [{ date: start.date, from: start.minutes, to: end.minutes }] : [];
  }

  const segments: DaySegment[] = [{ date: start.date, from: start.minutes, to: 1440 }];
  let cursor = addDays(start.date, 1);
  for (let guard = 0; cursor < end.date && guard < 400; guard++) {
    segments.push({ date: cursor, from: 0, to: 1440 });
    cursor = addDays(cursor, 1);
  }
  if (end.minutes > 0) segments.push({ date: end.date, from: 0, to: end.minutes });
  return segments.filter((s) => s.to > s.from);
}

/**
 * Sort and merge intervals, joining ones that touch as well as ones that
 * overlap. Exported because the payroll mid-day gap check (lib/payroll/verify.ts,
 * spec 1.8) asks the same question of PUNCHES that this file asks of SHIFTS,
 * and the two must not drift apart.
 */
export function mergeIntervals(intervals: { from: number; to: number }[]): { from: number; to: number }[] {
  const sorted = [...intervals].sort((a, b) => a.from - b.from || a.to - b.to);
  const merged: { from: number; to: number }[] = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last && interval.from <= last.to) last.to = Math.max(last.to, interval.to);
    else merged.push({ from: interval.from, to: interval.to });
  }
  return merged;
}

/** The stretches of [opens, closes) that `merged` does not cover. Exported for the same reason as mergeIntervals. */
export function uncovered(opens: number, closes: number, merged: { from: number; to: number }[]) {
  const gaps: { from: number; to: number }[] = [];
  let cursor = opens;
  for (const interval of merged) {
    if (cursor >= closes) break;
    if (interval.to <= cursor) continue;
    if (interval.from >= closes) break;
    if (interval.from > cursor) gaps.push({ from: cursor, to: interval.from });
    cursor = Math.max(cursor, interval.to);
  }
  if (cursor < closes) gaps.push({ from: cursor, to: closes });
  return gaps.filter((g) => g.to > g.from);
}

/**
 * The shifts whose New York span touches the week at all. Callers query a
 * padded window; this trims it to what can matter. Wider than "starts in the
 * week" on purpose: a shift starting Saturday evening and running into Sunday
 * morning is standing in the store, and a check that could not see it would
 * invent a gap at Sunday open.
 */
export function shiftsTouchingWeek<T extends { starts_at: string; ends_at: string }>(shifts: T[], weekStart: string): T[] {
  const weekEnd = addDays(weekStart, 7);
  return shifts.filter((shift) => {
    const startDate = nyWallClock(shift.starts_at).date;
    const endDate = nyWallClock(shift.ends_at).date;
    return startDate < weekEnd && endDate >= weekStart;
  });
}

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

/**
 * Check one week. Returns every uncovered stretch inside staffed hours, plus
 * the days whose hours nobody has set (reported, never blocking) and the open
 * days checked against open hours because the minutes were not set.
 *
 * `shifts` may contain anything — the caller usually passes a padded query
 * window. Only the seven dates of the week are examined, and only shifts that
 * actually cover (assigned + in-store) count.
 */
export function checkWeekCoverage(input: {
  weekStart: string;
  storeHours: StoreHoursRow[];
  exceptions: StoreHoursException[];
  shiftTypes: ShiftTypeCoverage[];
  shifts: CoverageShift[];
  /** "Business closed" annotations overlapping the week. Optional. */
  closedRanges?: ClosedDateRange[];
  /** The open-up and close-down rows (any dates). None: every open day is checked against open hours. */
  staffing?: StaffingSettingRow[];
}): CoverageResult {
  const { weekStart, storeHours, exceptions, shiftTypes, shifts } = input;
  const closedRanges = input.closedRanges ?? [];
  const inStoreByName = new Map(shiftTypes.map((t) => [t.name, t.in_store]));

  const byDate = new Map<string, { from: number; to: number }[]>();
  for (const shift of shifts) {
    if (!shiftCovers(shift, inStoreByName)) continue;
    for (const segment of shiftSegments(shift)) {
      const list = byDate.get(segment.date);
      if (list) list.push({ from: segment.from, to: segment.to });
      else byDate.set(segment.date, [{ from: segment.from, to: segment.to }]);
    }
  }

  const gaps: CoverageGap[] = [];
  const hoursNotSet: HoursNotSetDay[] = [];
  const staffingNotSet: string[] = [];

  for (const date of weekDates(weekStart)) {
    const window = staffedWindow(date, resolveOpenWindow(date, storeHours, exceptions, closedRanges), input.staffing ?? []);
    if (window.state === "unset") {
      hoursNotSet.push({ date, weekday: weekdayOf(date) });
      continue;
    }
    if (window.state === "closed") continue;
    if (window.missing.length) staffingNotSet.push(date);
    const merged = mergeIntervals(byDate.get(date) ?? []);
    for (const gap of uncovered(window.opens, window.closes, merged)) {
      gaps.push({ date, from: formatMinutes(gap.from), to: formatMinutes(gap.to) });
    }
  }

  return { gaps, hoursNotSet, staffingNotSet };
}

// ---------------------------------------------------------------------------
// Plain-words formatting. Kept here (rather than in the
// component) because it is pure and worth testing.
// ---------------------------------------------------------------------------

/** "14:00" → "2:00 PM". */
export function formatClock(hhmm: string): string {
  const minutes = parseTime(hhmm);
  if (minutes === null) return hhmm;
  const hour24 = Math.floor(minutes / 60) % 24;
  const suffix = hour24 >= 12 ? "PM" : "AM";
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour12}:${String(minutes % 60).padStart(2, "0")} ${suffix}`;
}

/** "2026-09-22" → "Tue Sep 22". */
export function formatDayLabel(date: string): string {
  const d = new Date(date + "T00:00:00Z");
  if (Number.isNaN(d.getTime())) return date;
  return `${DAY_NAMES[d.getUTCDay()]} ${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

/** "Tue Sep 22: nobody in store 2:00 PM to 4:00 PM". */
export function describeGap(gap: CoverageGap): string {
  return `${formatDayLabel(gap.date)}: nobody in store ${formatClock(gap.from)} to ${formatClock(gap.to)}`;
}

/** "Tue Sep 22, Wed Sep 23": the open days checked against open hours because the minutes were not set. */
export function describeStaffingNotSet(dates: string[]): string {
  return dates.map(formatDayLabel).join(", ");
}

/** "Mon, Tue" — the short weekday names of the days whose hours are unset. */
export function describeHoursNotSet(days: HoursNotSetDay[]): string {
  return days.map((d) => DAY_NAMES[d.weekday] ?? d.date).join(", ");
}
