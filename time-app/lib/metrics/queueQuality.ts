// The queue tiles on the Metrics page (withers-ventures-home #881; #134
// decisions 10 and 29). One tile per queue in the deviation log (crm-app
// supabase/crm/017): of the items that went through the queue, the share with
// no deviation, over a trailing 28 days, drawn as a 0-to-1 line against the
// queue's own target.
//
//   miss          a deviation in the queue, first seen that day, that deviation
//                 triage has not called noise.
//   per 1,000     misses over the trailing 28 days, per 1,000 items.
//   share right   1 - misses / items over the same 28 days (never below 0).
//   target        the queue's misses per 1,000 over its first 28 whole days of
//                 being watched (from `watchedFrom`, the day its source started
//                 writing). Fixed once set; until then the tile has none.
//   state         red while a deviation over the severity bar is open in the
//                 queue; otherwise green at or better than target, amber when
//                 worse. A queue whose items are not counted, or that has no
//                 target yet, or no items lately, has no colour.
//
// Pure: the rows come from public.metric_queue_days (crm/021, queueDaysSql.ts).

import { addDays } from "./dates.ts";

export const WINDOW_DAYS = 28;

/** One row of public.metric_queue_days. */
export type QueueDayRow = { part: "misses" | "items" | "over_bar"; name: string; day: string | null; n: number };

export type QueueArea = "catering" | "staff" | "machines" | "agents" | "bug_reports" | "other";

export const AREA_LABEL: Record<QueueArea, string> = {
  catering: "Catering",
  staff: "Withers Time",
  machines: "Machines and checks",
  agents: "Agents and code",
  bug_reports: "Bug reports, by area",
  other: "Other queues",
};

export type QueueDef = {
  /** The queue label in the deviation log. */
  queue: string;
  /** What the tile is called. */
  name: string;
  area: QueueArea;
  /** What writes this queue's deviations. */
  writtenBy: string;
  /** The item source its misses are counted against (crm/021), and what one item is called. */
  items?: { source: string; noun: string };
  /** The first day its source wrote to the log (YYYY-MM-DD, New York). */
  watchedFrom?: string;
};

// Sources' start days: the queue checks, the alert kit, the error observer and
// the hand edits all went live on 2026-12-12 (#134 build frame).
const LIVE = "2026-12-12";
const CHECKS = "the queue checks, every 15 minutes (#870)";

/** Every queue the tiles know, in the order they are drawn. A queue in the log but not here still gets a tile, under Other queues. */
export const QUEUE_DEFS: QueueDef[] = [
  { queue: "quote_jobs_failed", name: "Quote jobs failed, deal still open", area: "catering", writtenBy: CHECKS, items: { source: "quote_jobs", noun: "quote jobs" }, watchedFrom: LIVE },
  { queue: "quote_jobs_waiting", name: "Quote jobs stuck waiting or running", area: "catering", writtenBy: CHECKS, items: { source: "quote_jobs", noun: "quote jobs" }, watchedFrom: LIVE },
  { queue: "quote_jobs", name: "Quote job errors", area: "catering", writtenBy: "the error observer, every 30 minutes (#873)", items: { source: "quote_jobs", noun: "quote jobs" }, watchedFrom: LIVE },
  { queue: "calendar_writes", name: "Calendar updates not made", area: "catering", writtenBy: CHECKS, items: { source: "calendar_actions", noun: "calendar updates" }, watchedFrom: LIVE },
  { queue: "deals_booked_no_date", name: "Booked Paid with no event date", area: "catering", writtenBy: CHECKS, items: { source: "deals_booked", noun: "deals booked" }, watchedFrom: LIVE },
  { queue: "deals_unpaid_after_event", name: "Event done, not paid in full", area: "catering", writtenBy: CHECKS, items: { source: "deals_completed", noun: "deals completed" }, watchedFrom: LIVE },
  { queue: "invoices_unpaid_after_event", name: "Invoices unpaid after the event", area: "catering", writtenBy: CHECKS, items: { source: "invoices_sent", noun: "invoices sent" }, watchedFrom: LIVE },
  { queue: "catering_deals", name: "Deals fixed by hand", area: "catering", writtenBy: "the hand-edit check, every 15 minutes (#875)", items: { source: "deals_changed", noun: "daily deal changes" }, watchedFrom: LIVE },
  { queue: "availability_emails", name: "Availability changes not emailed", area: "staff", writtenBy: CHECKS, items: { source: "availability_digests", noun: "nightly emails" }, watchedFrom: LIVE },
  { queue: "shift_change_emails", name: "Shift changes not emailed", area: "staff", writtenBy: CHECKS, items: { source: "shift_digests", noun: "shift summaries" }, watchedFrom: LIVE },
  { queue: "coi_requests_failed", name: "Insurance certificate requests failed", area: "staff", writtenBy: CHECKS, items: { source: "coi_requests", noun: "requests" }, watchedFrom: LIVE },
  { queue: "pay_tables_failed", name: "Pay table builds failed", area: "staff", writtenBy: CHECKS, items: { source: "payroll_sheets", noun: "pay table builds" }, watchedFrom: LIVE },
  { queue: "pay_tables_waiting", name: "Pay table builds waiting", area: "staff", writtenBy: CHECKS, items: { source: "payroll_sheets", noun: "pay table builds" }, watchedFrom: LIVE },
  { queue: "cash_count_reminders", name: "Cash count reminders", area: "staff", writtenBy: CHECKS, items: { source: "cash_count_reminders", noun: "reminders posted" }, watchedFrom: LIVE },
  { queue: "processes", name: "Scheduled processes failing or quiet", area: "machines", writtenBy: "the alert kit on each machine (#872)" },
  { queue: "error_observer", name: "Error observer could not read", area: "machines", writtenBy: "the error observer (#873)", items: { source: "pool:error-observer", noun: "observer runs" }, watchedFrom: LIVE },
  { queue: "queue_checks", name: "Queue checks could not read", area: "machines", writtenBy: "the queue checks (#870)", items: { source: "pool:queue-checks", noun: "check runs" }, watchedFrom: LIVE },
  { queue: "merge_gate", name: "Merge gate", area: "agents", writtenBy: "the merge gate" },
  { queue: "review_loop", name: "Review loop", area: "agents", writtenBy: "the review pass and review-wait" },
  { queue: "afk_manager", name: "AFK Manager", area: "agents", writtenBy: "AFK Manager retros and its log (#876)" },
  { queue: "agent_sessions", name: "Agent sessions", area: "agents", writtenBy: "agent trip-ups and retros (#876)" },
  ...(
    [
      ["catering", "Catering"],
      ["bookkeeping", "Bookkeeping"],
      ["receipts", "Receipts"],
      ["sales_pulls", "Sales pulls"],
      ["outreach", "Outreach"],
      ["withers_time", "Withers Time"],
      ["crm", "CRM"],
      ["store", "Store"],
      ["sf_mirror", "Salesforce mirror"],
      ["personal_finance", "Personal finance"],
      ["infra", "Machines and setup"],
      ["ci", "CI"],
    ] as const
  ).map(([queue, name]): QueueDef => ({ queue, name, area: "bug_reports", writtenBy: "people and agents, as bug issues (#877 imported the past ones)" })),
];

export type QueueDay = {
  day: string;
  misses: number;
  /** Null for a queue whose items are not counted. */
  items: number | null;
  /** Over the trailing 28 days (from the day it was first watched, if later). */
  misses28: number;
  items28: number | null;
  /** Misses per 1,000 items over the same days; null with nothing to divide by. */
  perThousand: number | null;
  /** 1 - misses28 / items28, never below 0; null with no items in the window, before the queue was watched, or with items not counted. */
  share: number | null;
};

export type QueueTarget =
  | { status: "set"; from: string; to: string; misses: number; items: number; perThousand: number; share: number }
  | { status: "pending"; from: string; setOn: string }
  | { status: "no_items"; from: string; to: string }
  | { status: "none" };

export type QueueState = "red" | "amber" | "green" | "no_target" | "quiet" | "uncounted";

export type QueueTile = {
  def: QueueDef;
  /** One per day of the chart, oldest first. */
  days: QueueDay[];
  /** The last day's trailing 28 days. */
  now: QueueDay;
  target: QueueTarget;
  /** Deviations over the severity bar still open. */
  overBar: number;
  state: QueueState;
};

/** The first day the tiles need read: the chart's first day less 27 (its trailing window), or the earliest target window, whichever is earlier. */
export function queueDaysFrom(today: string, periodDays: number): string {
  const chartFrom = addDays(today, -(periodDays - 1) - (WINDOW_DAYS - 1));
  const watched = QUEUE_DEFS.map((d) => d.watchedFrom).filter((d): d is string => Boolean(d));
  return watched.reduce((a, b) => (b < a ? b : a), chartFrom);
}

function dayRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

function sumOver(byDay: Map<string, number>, from: string, to: string): number {
  let s = 0;
  for (const [d, n] of byDay) if (d >= from && d <= to) s += n;
  return s;
}

const later = (a: string, b: string | undefined) => (b && b > a ? b : a);

/** The first day of the trailing window that ends on `day`: 27 days before, or the day the queue was first watched if later. */
export function windowStart(def: QueueDef, day: string): string {
  return later(addDays(day, -(WINDOW_DAYS - 1)), def.watchedFrom);
}

/** Misses per 1,000 items; null with no items to divide by. */
export function perThousand(misses: number, items: number | null): number | null {
  return items ? (misses / items) * 1000 : null;
}

/** The share of items with no miss: 1 - misses / items, never below 0. */
export function shareRight(misses: number, items: number): number | null {
  if (items <= 0) return null;
  return Math.max(0, 1 - misses / items);
}

export function targetFor(def: QueueDef, items: Map<string, number>, misses: Map<string, number>, today: string): QueueTarget {
  if (!def.items || !def.watchedFrom) return { status: "none" };
  const from = def.watchedFrom;
  const to = addDays(from, WINDOW_DAYS - 1);
  // The 28th day has to be over before its count is whole.
  if (today <= to) return { status: "pending", from, setOn: addDays(to, 1) };
  const n = sumOver(items, from, to);
  if (n === 0) return { status: "no_items", from, to };
  const m = sumOver(misses, from, to);
  return { status: "set", from, to, misses: m, items: n, perThousand: perThousand(m, n)!, share: shareRight(m, n)! };
}

function stateOf(overBar: number, def: QueueDef, now: QueueDay, target: QueueTarget): QueueState {
  if (overBar > 0) return "red";
  if (!def.items) return "uncounted";
  if (!now.items28) return "quiet";
  if (target.status !== "set") return "no_target";
  // Compared as fractions, not rounded figures: 1 in 1,000 is not "at" 0.6 per 1,000.
  return now.misses28 * target.items <= target.misses * now.items28 ? "green" : "amber";
}

/** Every tile, in QUEUE_DEFS order, then any queue in the log the list does not name. */
export function queueTiles(rows: QueueDayRow[], today: string, periodDays: number): QueueTile[] {
  const misses = new Map<string, Map<string, number>>();
  const items = new Map<string, Map<string, number>>();
  const overBar = new Map<string, number>();
  for (const r of rows) {
    if (r.part === "over_bar") {
      overBar.set(r.name, (overBar.get(r.name) ?? 0) + r.n);
      continue;
    }
    if (!r.day) continue;
    const into = r.part === "misses" ? misses : items;
    const m = into.get(r.name) ?? new Map<string, number>();
    m.set(r.day, (m.get(r.day) ?? 0) + r.n);
    into.set(r.name, m);
  }

  const known = new Set(QUEUE_DEFS.map((d) => d.queue));
  const extra = [...new Set([...misses.keys(), ...overBar.keys()])]
    .filter((q) => !known.has(q))
    .sort()
    .map((queue): QueueDef => ({ queue, name: queue.replace(/_/g, " "), area: "other", writtenBy: "a source this page does not name yet" }));

  const chart = dayRange(addDays(today, -(periodDays - 1)), today);
  return [...QUEUE_DEFS, ...extra].map((def) => {
    const qMisses = misses.get(def.queue) ?? new Map<string, number>();
    const qItems = def.items ? items.get(def.items.source) ?? new Map<string, number>() : null;
    const days = chart.map((day): QueueDay => {
      const from = windowStart(def, day);
      const watched = !def.watchedFrom || day >= def.watchedFrom;
      const misses28 = watched ? sumOver(qMisses, from, day) : 0;
      const items28 = qItems && watched ? sumOver(qItems, from, day) : null;
      return {
        day,
        misses: qMisses.get(day) ?? 0,
        items: qItems ? qItems.get(day) ?? 0 : null,
        misses28,
        items28,
        perThousand: perThousand(misses28, items28),
        share: items28 == null ? null : shareRight(misses28, items28),
      };
    });
    const now = days[days.length - 1];
    const target = targetFor(def, qItems ?? new Map(), qMisses, today);
    const ob = overBar.get(def.queue) ?? 0;
    return {
      def,
      days,
      now,
      target,
      overBar: ob,
      state: stateOf(ob, def, now, target),
    };
  });
}

/** Tiles grouped by area, in the areas' order; an area with no tile is left out. A bug-report area with nothing in the period is left out too. */
export function tilesByArea(tiles: QueueTile[]): { area: QueueArea; tiles: QueueTile[] }[] {
  const order: QueueArea[] = ["catering", "staff", "machines", "agents", "bug_reports", "other"];
  return order
    .map((area) => ({
      area,
      tiles: tiles.filter((t) => t.def.area === area && (area !== "bug_reports" || t.overBar > 0 || t.days.some((d) => d.misses > 0))),
    }))
    .filter((g) => g.tiles.length > 0);
}

// ---- The 0-to-1 scale --------------------------------------------------------
//
// A plain 0-to-1 axis puts 99% and 100% a hundredth of the height apart: the
// difference that matters would vanish (the human's note on #881). The tiles
// draw the share right on a "nines" scale instead: each step up is ten times
// fewer misses. 0% sits at 0, 90% at 1, 99% at 2, 99.9% at 3 and 100% at the
// top, 4. It is one continuous, ordered scale over the whole of 0 to 1, so a
// line still only goes up when the queue gets better. A share between 99.99%
// and 100% would sit on the top line; with fewer than 10,000 items in 28 days
// a single miss keeps a queue below 99.99%, so the top line means none.

export const NINES_TOP = 4;

export function nines(share: number): number {
  if (share >= 1) return NINES_TOP;
  if (share <= 0) return 0;
  return Math.min(NINES_TOP, -Math.log10(1 - share));
}

export const SHARE_TICKS: { at: number; label: string }[] = [
  { at: 0, label: "0%" },
  { at: 1, label: "90%" },
  { at: 2, label: "99%" },
  { at: 3, label: "99.9%" },
  { at: 4, label: "100%" },
];

/** A share as a percent that never reads 100% unless nothing was missed: rounded down, with more places as it nears 100. */
export function formatShare(share: number | null): string {
  if (share == null) return "–";
  if (share >= 1) return "100%";
  const pct = share * 100;
  const places = pct >= 99.9 ? 2 : 1;
  const f = 10 ** places;
  return `${(Math.floor(pct * f) / f).toFixed(places)}%`;
}

export function formatPerThousand(v: number | null): string {
  if (v == null) return "–";
  if (v === 0) return "0";
  return v >= 100 ? Math.round(v).toLocaleString("en-US") : v.toFixed(1);
}

export const STATE_LABEL: Record<QueueState, string> = {
  red: "Over the severity bar",
  amber: "Worse than target",
  green: "At or better than target",
  no_target: "No target yet",
  quiet: "No items lately",
  uncounted: "Items not counted",
};
