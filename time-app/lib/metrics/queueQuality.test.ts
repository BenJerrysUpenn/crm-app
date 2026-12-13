// The queue tiles (withers-ventures-home #881): misses per 1,000 items over a
// trailing 28 days, the target from a queue's first 28 watched days, the
// colours, and the scale that keeps 99% and 100% apart. Invented figures.
//
//   npm test

import { test } from "node:test";
import assert from "node:assert/strict";

import { addDays } from "./dates.ts";
import {
  NINES_TOP, QUEUE_DEFS, formatPerThousand, formatShare, nines, queueDaysFrom, queueTiles, shareRight, tilesByArea, type QueueDayRow,
} from "./queueQuality.ts";

const WATCHED = "2026-12-12";
const day = (n: number) => addDays(WATCHED, n);

/** `n` items a day on quote_jobs from the watched day, for `days` days. */
function quoteJobs(perDay: number, days: number, start = 0): QueueDayRow[] {
  return Array.from({ length: days }, (_, i) => ({ part: "items" as const, name: "quote_jobs", day: day(start + i), n: perDay }));
}
const miss = (queue: string, d: number, n = 1): QueueDayRow => ({ part: "misses", name: queue, day: day(d), n });
const tile = (rows: QueueDayRow[], today: string, queue = "quote_jobs_failed", period = 30) =>
  queueTiles(rows, today, period).find((t) => t.def.queue === queue)!;

test("the share right is 1 less misses over items, never below 0, and unknown with no items", () => {
  assert.equal(shareRight(0, 50), 1);
  assert.equal(shareRight(1, 100), 0.99);
  assert.equal(shareRight(5, 2), 0);
  assert.equal(shareRight(0, 0), null);
});

test("on the nines scale 99% and 100% sit a whole quarter of the height apart, and the order of shares is kept", () => {
  assert.equal(nines(0), 0);
  assert.ok(Math.abs(nines(0.9) - 1) < 1e-9);
  assert.ok(Math.abs(nines(0.99) - 2) < 1e-9);
  assert.ok(Math.abs(nines(0.999) - 3) < 1e-9);
  assert.equal(nines(1), NINES_TOP);
  assert.ok(Math.abs(nines(1) - nines(0.99) - 2) < 1e-9, "100% is two steps above 99% on a four-step axis");
  const shares = [0, 0.3, 0.9, 0.95, 0.99, 0.995, 0.999, 0.9995, 1];
  const ys = shares.map(nines);
  assert.deepEqual([...ys].sort((a, b) => a - b), ys, "the scale only goes up");
  // One miss in fewer than 10,000 items stays below the top line.
  assert.ok(nines(1 - 1 / 9999) < NINES_TOP);
});

test("a share never reads 100% unless nothing was missed", () => {
  assert.equal(formatShare(1), "100%");
  assert.equal(formatShare(0.99995), "99.99%");
  assert.equal(formatShare(0.9992), "99.92%");
  assert.equal(formatShare(0.9967), "99.6%");
  assert.equal(formatShare(0.5), "50.0%");
  assert.equal(formatShare(null), "–");
  assert.equal(formatPerThousand(3.333), "3.3");
  assert.equal(formatPerThousand(0), "0");
  assert.equal(formatPerThousand(250), "250");
});

test("misses per 1,000 run over the trailing 28 days, from the day the queue was first watched", () => {
  const rows = [...quoteJobs(10, 40), miss("quote_jobs_failed", 2), miss("quote_jobs_failed", 30, 2), miss("quote_jobs_failed", -3)];
  const early = tile(rows, day(20));
  // Watched from day 0: the miss on day -3 never counts, the one on day 2 does.
  assert.equal(early.now.misses28, 1);
  assert.equal(early.now.items28, 210);
  assert.equal(early.days.length, 30);
  assert.equal(early.days[29].day, day(20));
  // A day before the queue was watched has no line.
  assert.equal(early.days.find((d) => d.day === day(-1))!.share, null);
  assert.equal(early.days.find((d) => d.day === day(0))!.share, 1);
  // Days 12 to 39: the miss on day 2 has left the window; the two on day 30 are in it.
  const t = tile(rows, day(39));
  assert.equal(t.now.misses28, 2);
  assert.equal(t.now.items28, 280);
  // 2 misses in 280 items: 7.142857... per 1,000.
  assert.ok(Math.abs(t.now.perThousand! - 7.142857) < 1e-6);
});

test("the target is the queue's first 28 watched days, set the day after the 28th", () => {
  const rows = [...quoteJobs(10, 60), miss("quote_jobs_failed", 5), miss("quote_jobs_failed", 27), miss("quote_jobs_failed", 28)];
  const pending = tile(rows, day(27)).target;
  assert.deepEqual(pending, { status: "pending", from: WATCHED, setOn: day(28) });
  const set = tile(rows, day(28)).target;
  assert.equal(set.status, "set");
  if (set.status !== "set") return;
  assert.equal(set.misses, 2, "day 28 is after the target window");
  assert.equal(set.items, 280);
  assert.ok(Math.abs(set.perThousand - 7.142857) < 1e-6);
  // Fixed once set: the same target sixty days on.
  const later = tile(rows, day(59)).target;
  assert.deepEqual(later, set);
});

test("green at or better than target, amber when worse, compared as fractions", () => {
  const base = [...quoteJobs(10, 80), miss("quote_jobs_failed", 5)]; // target: 1 in 280
  assert.equal(tile(base, day(60)).state, "green", "no misses since is better");
  assert.equal(tile([...base, miss("quote_jobs_failed", 50)], day(60)).state, "green", "1 in 280 is at target");
  assert.equal(tile([...base, miss("quote_jobs_failed", 50, 2)], day(60)).state, "amber", "2 in 280 is worse");
});

test("red while a deviation over the severity bar is open, whatever the line says", () => {
  const rows = [...quoteJobs(10, 80), { part: "over_bar" as const, name: "quote_jobs_failed", day: null, n: 1 }];
  const t = tile(rows, day(60));
  assert.equal(t.overBar, 1);
  assert.equal(t.state, "red");
  // A queue with no item count goes red too.
  const p = tile([{ part: "over_bar", name: "processes", day: null, n: 2 }], day(60), "processes");
  assert.equal(p.state, "red");
});

test("no colour without a target, with no items lately, or with items not counted", () => {
  assert.equal(tile(quoteJobs(10, 5), day(4)).state, "no_target");
  assert.equal(tile(quoteJobs(10, 5), day(60)).state, "quiet");
  const processes = tile([miss("processes", 1)], day(3), "processes");
  assert.equal(processes.state, "uncounted");
  assert.equal(processes.now.items28, null);
  assert.equal(processes.days.at(-1)!.share, null);
  assert.equal(processes.now.misses28, 1);
});

test("a queue in the log that the list does not name still gets a tile, under Other queues", () => {
  const tiles = queueTiles([miss("new_queue", 1)], day(3), 30);
  const t = tiles.find((x) => x.def.queue === "new_queue")!;
  assert.equal(t.def.area, "other");
  assert.equal(t.state, "uncounted");
  const groups = tilesByArea(tiles);
  assert.equal(groups.at(-1)!.area, "other");
});

test("a bug-report area with nothing in the period is left out; watched queues always show", () => {
  const groups = tilesByArea(queueTiles([miss("receipts", 1)], day(3), 30));
  const reports = groups.find((g) => g.area === "bug_reports")!;
  assert.deepEqual(reports.tiles.map((t) => t.def.queue), ["receipts"]);
  assert.ok(groups.find((g) => g.area === "catering")!.tiles.length >= 8);
});

test("the read starts early enough for the chart's first trailing window and every target window", () => {
  // A 30-day chart ending Dec 12 starts Nov 13; its first day's 28-day window starts Oct 17.
  assert.equal(queueDaysFrom("2026-12-12", 30), "2026-10-17");
  assert.equal(queueDaysFrom("2027-06-01", 30), WATCHED);
  for (const d of QUEUE_DEFS) if (d.items) assert.ok(d.watchedFrom, `${d.queue} has a watched-from day`);
});
