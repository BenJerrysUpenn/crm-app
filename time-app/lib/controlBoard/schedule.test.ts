// The Schedule page's labor line and day headers (bj-finance #695), pinned
// as the manager reads them. Round invented figures so each expectation can
// be checked by hand; crm-app is public, so nothing here is a real rate,
// salary or sale.
//
//   npm test        (node --test; Node runs TypeScript directly)

import { test } from "node:test";
import assert from "node:assert/strict";

import { trendFactor, type Derived, type MonthlySalesRow } from "./math.ts";
import {
  addDays, DELIVERY_SHARE_DAYS, DELIVERY_SHARE_MIN_DAYS, isMarketingDeal, MISSING, NO_DELIVERY_SHARE, recentDelivery, scheduleLabor, trainingMonth, workKind,
  type LaborPerson, type LaborShift, type ScheduleLaborInput,
} from "./schedule.ts";
import { laborVsTarget, type LaborDayRow } from "../metrics/laborTarget.ts";
import type { SalaryRow, SettingRow } from "./settings.ts";

const close = (a: number | null, b: number, msg?: string) => {
  assert.ok(a != null, msg ?? `expected ${b}, got null`);
  assert.ok(Math.abs(a - b) < 1e-6, `${msg ?? ""} expected ${b}, got ${a}`);
};
const val = (d: Derived) => d.value;

// The week of Sunday 2030-10-13. October in New York is UTC-4.
const WEEK = "2030-10-13";
const DATES = Array.from({ length: 7 }, (_, i) => addDays(WEEK, i));
const TODAY = "2030-10-10";
/** A New York wall-clock time on a day, as UTC ISO (EDT, UTC-4). */
const ny = (day: string, hhmm: string, nextDay = false) => {
  const [h, m] = hhmm.split(":").map(Number);
  const d = new Date(`${nextDay ? addDays(day, 1) : day}T00:00:00Z`);
  d.setUTCHours(h + 4, m);
  return d.toISOString();
};

let nextId = 1;
const row = (key: string, value: number, detail: SettingRow["detail"] = {}, effective_from = "2030-01-01"): SettingRow => ({
  id: nextId++, key, value, detail, effective_from, review_by: "2031-12-31", source: "invented", method: null, recorded_by: null, recorded_at: `${effective_from}T00:00:00Z`,
});

// Sales 800,000 + 200,000; payroll 25%; taxes and comp add 25% to wages
// (15% + 5% + 4% + $1 per $100). With nobody salaried: 250,000 / 1.25 =
// 200,000 of hourly wages, an hourly goal of 20%.
const BOARD: SettingRow[] = [
  row("sales_estimate.in_store", 800_000),
  row("sales_estimate.catering", 200_000),
  row("target.payroll_pct", 0.25),
  row("tax.fica", 0.15, { wage_cap: null }),
  row("tax.futa", 0.05, { wage_cap: null }),
  row("tax.pa_uc", 0.04, { wage_cap: null }),
  row("tax.workers_comp", 1),
  row("rule.catering_premium", 2, { cap_rate: 21 }),
  row("rule.solo_close", 30, { min_alone_hours: 4, out_at_or_after: "22:00" }),
];

// Trend: 11,000 last September over 10,000 the September before = 1.1.
const MONTHLY: MonthlySalesRow[] = [
  { month: "2030-09-01", source: "qbo", in_store: 11_000 },
  { month: "2029-09-01", source: "seller", in_store: 10_000 },
];

// Two active hourly people at 10 and 20: an average rate of 15.
const PEOPLE: LaborPerson[] = [
  { id: "ten", name: "Ten Hourly", hourly_rate: 10, pay_type: "hourly", active: true },
  { id: "twenty", name: "Twenty Hourly", hourly_rate: 20, pay_type: "hourly", active: true },
  { id: "sal", name: "Sal Salaried", hourly_rate: null, pay_type: "salaried", active: true },
];

const withPeople = (...extra: LaborPerson[]) => new Map([...PEOPLE, ...extra].map((p) => [p.id, p]));

// Last year: 1,000 of in-store sales on each of the seven matching weekdays.
const lastYear = (except: string[] = []) => new Map(DATES.map((d) => addDays(d, -364)).filter((d) => !except.includes(d)).map((d) => [d, 1_000]));

let shiftId = 1;
const shift = (employee_id: string | null, day: string, from: string, to: string, position: string | null = "Scooper", toNextDay = false): LaborShift => ({
  id: shiftId++, employee_id, starts_at: ny(day, from), ends_at: ny(day, to, toNextDay), position,
});

function input(over: Partial<ScheduleLaborInput> = {}): ScheduleLaborInput {
  return {
    dates: DATES,
    shifts: [],
    people: new Map(PEOPLE.map((p) => [p.id, p])),
    inStoreByName: new Map([["Scooper", true], ["Catering", false], ["Marketing", false], ["Meeting", false]]),
    settings: BOARD,
    salaries: [] as SalaryRow[],
    salaried: [],
    trend: trendFactor(TODAY, MONTHLY, []),
    inStoreByDay: lastYear(),
    // No delivery last year and a known share of 0, so a target is in-store's alone unless a test adds delivery.
    deliveryByDay: new Map(),
    deliveryShare: { value: 0, needs: [] },
    marketingDeals: new Set(),
    ...over,
  };
}

// ---------------------------------------------------------------------------
// Day headers: all scheduled hours / that day's target hours
// ---------------------------------------------------------------------------

test("a day's target is last year's same weekday (in-store + delivery, none here) x trend, x the hourly goal, / the average active hourly rate", () => {
  const l = scheduleLabor(input());
  const sun = l.days[0];
  assert.equal(sun.lastYearDay, "2029-10-14", "52 weeks earlier: the same weekday");
  close(val(sun.trendedInStore), 1_100);
  close(val(sun.lastYearDelivery), 0);
  close(val(sun.projectedSales), 1_100);
  close(val(sun.hourlyGoal), 0.2);
  close(val(sun.targetDollars), 220);
  close(val(sun.targetHours), 220 / 15);

  close(val(l.target.dollars), 220 * 7, "the week's target is the sum of its days");
  close(val(l.target.hours), (220 * 7) / 15);
  assert.equal(l.boardEmpty, false);
});

test("catering on the day never adds to projected sales or the target", () => {
  const l = scheduleLabor(input({ shifts: [{ ...shift("ten", "2030-10-14", "10:00", "15:00", "Catering"), deal_id: 7 }] }));
  close(val(l.days[1].projectedSales), 1_100, "1,000 x 1.1, whatever the deal is worth");
  close(val(l.days[1].targetDollars), 220);
  close(val(l.days[1].targetHours), 220 / 15);
});

// ---------------------------------------------------------------------------
// Delivery (Alina, 2026-11-18): the scoopers make the delivery orders, so
// last year's delivery is in projected sales. A day's own delivery when on
// file (migration 61), else its in-store x the recent delivery share.
// ---------------------------------------------------------------------------

const SHARE_10 = { value: 0.1, needs: [] };

test("a last-year day with delivery on file adds that delivery to projected sales, trended", () => {
  // Monday last year: 1,000 in-store and 200 of delivery on file. (1,000 + 200) x 1.1 = 1,320, x 20% = 264.
  const l = scheduleLabor(input({ deliveryByDay: new Map([[addDays(MON, -364), 200]]), deliveryShare: SHARE_10 }));
  const mon = l.days[1];
  close(val(mon.lastYearDelivery), 200, "the day's own figure, not the share's 100");
  close(val(mon.trendedInStore), 1_100);
  close(val(mon.projectedSales), 1_320);
  close(val(mon.targetDollars), 264);
  close(val(mon.targetHours), 264 / 15);
  assert.equal(mon.short, null);
});

test("a last-year day with no delivery on file uses its in-store x the recent delivery share", () => {
  // Sunday last year: 1,000 in-store, no delivery on file; 10% share: 100. (1,000 + 100) x 1.1 = 1,210.
  const l = scheduleLabor(input({ deliveryByDay: new Map([[addDays(MON, -364), 200]]), deliveryShare: SHARE_10 }));
  const sun = l.days[0];
  close(val(sun.lastYearDelivery), 100);
  close(val(sun.projectedSales), 1_210);
  close(val(sun.targetDollars), 242);
  // The week: six days at 1,210 and Monday at 1,320, x 20%.
  close(val(l.target.dollars), (6 * 1_210 + 1_320) * 0.2);
});

test("with no delivery share, a day with no delivery on file has no target, names what it needs, and its header says no delivery share", () => {
  const share = { value: null, needs: [NO_DELIVERY_SHARE] };
  const l = scheduleLabor(input({ deliveryByDay: new Map([[addDays(MON, -364), 200]]), deliveryShare: share }));
  const sun = l.days[0];
  assert.equal(sun.lastYearDelivery.value, null);
  assert.equal(sun.projectedSales.value, null);
  assert.equal(sun.targetHours.value, null);
  assert.deepEqual(sun.targetHours.needs, [NO_DELIVERY_SHARE]);
  assert.equal(sun.short, "no delivery share");
  // Monday has its own delivery on file, so it needs no share.
  close(val(l.days[1].projectedSales), 1_320);
  assert.equal(l.days[1].short, null);
  assert.equal(l.target.hours.value, null, "never a week total that quietly counts the delivery as zero");
  assert.deepEqual(l.target.hours.needs, [NO_DELIVERY_SHARE]);
  // A day with no last-year in-store either says that first.
  const both = scheduleLabor(input({ inStoreByDay: lastYear([addDays(DATES[0], -364)]), deliveryShare: share }));
  assert.equal(both.days[0].short, "no last-year sales");
  // A closed day needs no share.
  const closed = scheduleLabor(input({ deliveryShare: share, closedDays: new Set(DATES) }));
  close(val(closed.target.dollars), 0);
});

/** `n` days ending on `to`, newest first, each with `delivery` and `in_store`. */
const daysTo = (to: string, n: number, delivery: number | null, in_store = 1_000) => Array.from({ length: n }, (_, k) => ({ day: addDays(to, -k), in_store, delivery }));

test("the recent delivery share is the last 28 days' when 14 of them have delivery on file, whatever came before", () => {
  assert.equal(DELIVERY_SHARE_DAYS, 28);
  assert.equal(DELIVERY_SHARE_MIN_DAYS, 14);
  // The 28 days are Sep 12 to Oct 9: the later 14 on file at 10%, the earlier 14 not. Sep 11 and before are at 90%.
  // Days with no delivery on file are skipped on both sides: their 5,000 in-store does not dilute the share.
  const rows = [...daysTo("2030-10-09", 14, 100), ...daysTo("2030-09-25", 14, null, 5_000), ...daysTo("2030-09-11", 56, 900)];
  const r = recentDelivery(rows, "2030-10-09");
  close(val(r.share), 0.1);
  assert.equal(r.olderDays, null);
});

test("zero delivery on file is a share of 0, not missing", () => {
  const r = recentDelivery(daysTo("2030-10-09", 14, 0), "2030-10-09");
  close(val(r.share), 0);
  assert.equal(r.olderDays, null);
});

test("with recent delivery late, the share is the latest 28 days on file, and which days they are is said", () => {
  // 13 recent days on file at 380, 15 not; before them, 100 a day. The latest 28 on file: 13 x 380 + 15 x 100 = 6,440 on 28,000 in-store.
  const rows = [...daysTo("2030-10-09", 13, 380), ...daysTo("2030-09-26", 15, null), ...daysTo("2030-09-11", 56, 100)];
  const r = recentDelivery(rows.reverse(), "2030-10-09");
  close(val(r.share), 0.23);
  assert.deepEqual(r.olderDays, { from: "2030-08-28", to: "2030-10-09" });
});

test("14 days on file in the whole look-back are enough for a share", () => {
  const r = recentDelivery([...daysTo("2030-10-09", 28, null), ...daysTo("2030-09-11", 14, 100)], "2030-10-09");
  close(val(r.share), 0.1);
  assert.deepEqual(r.olderDays, { from: "2030-08-29", to: "2030-09-11" });
});

test("with under 14 days on file in the whole look-back the share is missing", () => {
  const none = { share: { value: null, needs: [NO_DELIVERY_SHARE] }, olderDays: null };
  assert.deepEqual(recentDelivery([...daysTo("2030-10-09", 28, null), ...daysTo("2030-09-11", 13, 100)], "2030-10-09"), none);
  assert.deepEqual(recentDelivery(daysTo("2030-10-09", 13, 100), "2030-10-09"), none);
  assert.deepEqual(recentDelivery([], "2030-10-09"), none);
  assert.equal(NO_DELIVERY_SHARE, "delivery sales on file for at least 14 of the last 84 days");
});

test("the share is missing when the days on file have no in-store sales, never a share over zero", () => {
  assert.deepEqual(recentDelivery(daysTo("2030-10-09", 14, 100, 0), "2030-10-09"), { share: { value: null, needs: [NO_DELIVERY_SHARE] }, olderDays: null });
});

test("the day header counts ALL scheduled hours that day, whoever works them", () => {
  const l = scheduleLabor(input({
    shifts: [
      shift("ten", "2030-10-14", "12:00", "18:00"),
      shift("sal", "2030-10-14", "09:00", "17:00"),
      shift(null, "2030-10-14", "18:00", "22:00"),
      shift("nobody-active", "2030-10-14", "10:00", "11:00"),
    ],
  }));
  assert.equal(l.days[1].scheduledHours, 6 + 8 + 4 + 1);
  assert.equal(l.totalHours, 19);
});

test("target hours use the average of ACTIVE hourly staff, so swapping who works does not move them", () => {
  const before = scheduleLabor(input({ shifts: [shift("ten", "2030-10-14", "12:00", "20:00")] }));
  const after = scheduleLabor(input({ shifts: [shift("twenty", "2030-10-14", "12:00", "20:00")] }));
  assert.equal(val(before.days[1].targetHours), val(after.days[1].targetHours));
  close(before.labor.total, 80);
  close(after.labor.total, 160, "the dollars show the cost of who is picked");

  const withInactive = scheduleLabor(input({
    people: withPeople({ id: "gone", name: "Gone Hourly", hourly_rate: 100, pay_type: "hourly", active: false }),
  }));
  close(val(withInactive.avgRate), 15, "an inactive person is not in the average");
});

test("pay type is read strictly: an active person with pay type not set is not in the average rate", () => {
  const l = scheduleLabor(input({
    people: withPeople({ id: "unset", name: "Unset Person", hourly_rate: 100, pay_type: null, active: true }),
  }));
  close(val(l.avgRate), 15);
  assert.equal(l.avgRateOver, 2);
});

test("a day with no last-year sales on file shows its target as missing with the day it looked for, and the week's target is missing too", () => {
  const l = scheduleLabor(input({ inStoreByDay: lastYear(["2029-10-16"]) }));
  const tue = l.days[2];
  assert.equal(tue.targetHours.value, null);
  assert.deepEqual(tue.lastYearInStore.needs, ["no in-store sales on file for Tue, Oct 16, 2029"]);
  assert.equal(tue.short, "no last-year sales");
  assert.notEqual(l.days[1].targetHours.value, null, "the other days still have targets");
  assert.equal(l.target.hours.value, null, "never a week total that quietly counts the day as zero");
  assert.deepEqual(l.target.hours.needs, ["no in-store sales on file for Tue, Oct 16, 2029"]);
});

test("with nothing on the control board every target is missing and the page knows the board is empty", () => {
  const l = scheduleLabor(input({ settings: [] }));
  assert.equal(l.boardEmpty, true);
  for (const d of l.days) {
    assert.equal(d.targetHours.value, null);
    assert.equal(d.short, "board not set");
  }
  assert.ok(l.target.hours.needs.includes("Total payroll target"), "says which board value it needs");
  assert.equal(l.target.dollars.value, null);
});

test("a trend with a partial month is missing, not 1 and not 0", () => {
  const l = scheduleLabor(input({ trend: trendFactor(TODAY, [MONTHLY[1]], [{ day: "2030-09-01", in_store: 500, basis: "booked", source: "square" }]) }));
  assert.equal(l.trend.factor.value, null);
  assert.deepEqual(l.days[0].targetHours.needs, ["in-store sales for 2030-09"]);
  assert.equal(l.days[0].short, "no trend");
});

test("with no active hourly staff on a rate, target hours are missing but target dollars still show", () => {
  const l = scheduleLabor(input({ people: new Map([["sal", PEOPLE[2]]]) }));
  close(val(l.days[0].targetDollars), 220);
  assert.equal(l.days[0].targetHours.value, null);
  assert.deepEqual(l.days[0].targetHours.needs, [MISSING.avgRate]);
  assert.equal(l.days[0].short, "no average rate");
});

test("with no active hourly staff on a rate, an open shift's $ is missing and the line says why, never $0", () => {
  const l = scheduleLabor(input({ people: new Map([["sal", PEOPLE[2]]]), shifts: [shift(null, "2030-10-14", "12:00", "16:00")] }));
  assert.equal(l.hourlyHours, 4);
  assert.equal(l.labor.total, 0);
  assert.equal(l.labor.none, true);
  assert.deepEqual(l.labor.notCounted, ["open shifts (4.0h): no active hourly staff with a rate on the Team page"]);
});

test("a board with sales estimates of zero says it needs a sales estimate above zero", () => {
  const settings = BOARD.map((r) => (r.key.startsWith("sales_estimate.") ? { ...r, value: 0 } : r));
  const l = scheduleLabor(input({ settings }));
  assert.equal(l.days[0].hourlyGoal.value, null);
  assert.deepEqual(l.days[0].hourlyGoal.needs, ["a sales estimate above zero"]);
  assert.equal(l.days[0].short, "board not set");
  assert.equal(l.boardEmpty, false, "values are on the board, just not usable");
});

test("the hourly goal is the board's as it stood on each day: a payroll target changed mid-week moves only the days after it", () => {
  const l = scheduleLabor(input({ settings: [...BOARD, row("target.payroll_pct", 0.3125, {}, "2030-10-16")] }));
  close(val(l.days[2].hourlyGoal), 0.2, "Tuesday still uses the old target");
  close(val(l.days[3].hourlyGoal), 0.25, "Wednesday on: 312,500 / 1.25 / 1,000,000");
});

test("salaried staff on the board come out of the hourly goal (fixed payroll first)", () => {
  // 50,000 salary + 25% taxes and comp = 62,500 fixed; (250,000 - 62,500) / 1.25 = 150,000: a 15% goal.
  const l = scheduleLabor(input({
    salaried: [{ id: "sal", name: "Sal Salaried" }],
    salaries: [{ id: 1, profile_id: "sal", annual_salary: 50_000, effective_from: "2030-01-01", review_by: "2031-01-01", source: "invented", method: null, recorded_by: null, recorded_at: "2030-01-01T00:00:00Z" }],
  }));
  close(val(l.days[0].hourlyGoal), 0.15);
});

// ---------------------------------------------------------------------------
// The week line: Total hours / Hourly labor: hours · $ / Target: hours · $
// ---------------------------------------------------------------------------

test("hourly labor $ is in-store hourly hours x rate, plus solo-close bonuses, plus open shifts at the average rate; salaried and catering left out", () => {
  const l = scheduleLabor(input({
    shifts: [
      shift("ten", "2030-10-14", "12:00", "20:00"), // 8h x 10 = 80
      shift("twenty", "2030-10-15", "10:00", "15:00", "Catering"), // catering work: out of the line, premium and all
      shift("sal", "2030-10-15", "09:00", "17:00"), // salaried: in total hours only
      shift(null, "2030-10-16", "12:00", "16:00"), // open 4h x 15 = 60
    ],
  }));
  assert.equal(l.totalHours, 25, "every shift is in total hours");
  assert.equal(l.hourlyHours, 12, "the in-store hourly 8h and the open 4h");
  close(l.labor.wages, 80);
  close(l.labor.open, 60);
  close(l.labor.solo, 0, "no night here has a closer out at or after the cut-off");
  close(l.labor.total, 140);
  assert.deepEqual(l.labor.notCounted, []);
  assert.equal(l.labor.none, false);
});

test("solo close: the last in-store closer alone the board's hours or more, out at or after its cut-off, earns the board's bonus", () => {
  const night = "2030-10-17";
  const l = scheduleLabor(input({
    shifts: [
      shift("twenty", night, "12:00", "18:00"),
      shift("ten", night, "17:00", "22:30"), // alone 18:00-22:30 = 4.5h, out 22:30
      shift("twenty", night, "20:00", "23:30", "Catering"), // catering work: does not close
      { ...shift("twenty", night, "21:00", "23:45"), deal_id: 9 }, // a store position on a marketing deal: marketing work, does not close
    ],
    marketingDeals: new Set([9]),
  }));
  close(l.labor.solo, 30);

  const early = scheduleLabor(input({ shifts: [shift("ten", night, "15:00", "21:30")] }));
  close(early.labor.solo, 0, "out before the cut-off");

  const notAlone = scheduleLabor(input({ shifts: [shift("ten", night, "15:00", "23:00"), shift("twenty", night, "16:00", "21:00")] }));
  close(notAlone.labor.solo, 0, "alone only from 21:00: 2 hours");

  const pastMidnight = scheduleLabor(input({ shifts: [shift("ten", night, "19:00", "00:30", "Scooper", true)] }));
  close(pastMidnight.labor.solo, 30, "a close after midnight is still that night");

  const salaried = scheduleLabor(input({ shifts: [shift("sal", night, "17:00", "23:00")] }));
  close(salaried.labor.solo, 0, "a salaried closer is not hourly labor");

  const open = scheduleLabor(input({ shifts: [shift(null, night, "17:00", "23:00")] }));
  close(open.labor.solo, 30, "an open closing shift will be someone hourly");
});

test("with no solo-close rule on the board, the $ shows what it has and says what it left out; a missing catering premium is not a gap, catering is out", () => {
  const settings = BOARD.filter((r) => !r.key.startsWith("rule."));
  const l = scheduleLabor(input({
    settings,
    shifts: [shift("ten", "2030-10-14", "12:00", "20:00"), shift("ten", "2030-10-15", "10:00", "12:00", "Catering")],
  }));
  close(l.labor.total, 80);
  assert.deepEqual(l.labor.notCounted, [MISSING.solo]);
  assert.equal(l.labor.none, false);
});

test("an hourly person with no rate: their hours are hourly hours, their $ is listed as not counted", () => {
  const l = scheduleLabor(input({
    people: withPeople({ id: "norate", name: "No Rate", hourly_rate: null, pay_type: "hourly", active: true }),
    shifts: [shift("norate", "2030-10-14", "12:00", "18:00")],
  }));
  assert.equal(l.hourlyHours, 6);
  assert.equal(l.labor.total, 0);
  assert.equal(l.labor.none, true, "nothing priced: the $ is missing, not $0");
  assert.deepEqual(l.labor.notCounted, ["No Rate: no hourly rate (6.0h)"]);
  assert.ok(l.notes[0].includes("No Rate"), "and is named as left out of the average");
});

test("someone with pay type not set: in total hours, not in hourly labor, and said so", () => {
  const l = scheduleLabor(input({
    people: withPeople({ id: "unset", name: "Unset Person", hourly_rate: 12, pay_type: null, active: true }),
    shifts: [shift("unset", "2030-10-14", "12:00", "16:00"), shift("ten", "2030-10-14", "16:00", "18:00")],
  }));
  assert.equal(l.totalHours, 6);
  assert.equal(l.hourlyHours, 2);
  close(l.labor.wages, 20);
  assert.ok(l.labor.notCounted.includes("Unset Person: pay type not set on the Team page (4.0h, not in hourly labor)"));
});

test("a shift held by someone no longer active still costs at their rate", () => {
  const l = scheduleLabor(input({
    people: withPeople({ id: "gone", name: "Gone Hourly", hourly_rate: 12, pay_type: "hourly", active: false }),
    shifts: [shift("gone", "2030-10-14", "12:00", "17:00")],
  }));
  close(l.labor.wages, 60);
});

test("shifts on the padding days either side of the week are not counted", () => {
  const l = scheduleLabor(input({ shifts: [shift("ten", "2030-10-12", "12:00", "20:00"), shift("ten", "2030-10-20", "12:00", "20:00")] }));
  assert.equal(l.totalHours, 0);
  assert.equal(l.labor.total, 0);
  assert.equal(l.labor.none, false, "nothing to price is a real $0");
});

// ---------------------------------------------------------------------------
// Catering and marketing work (Alina, 2026-11-16): out of the line, the way
// the Labor vs target card takes them out, never offset by a deal's quote
// ---------------------------------------------------------------------------

const MON = "2030-10-14";
const onDeal = (s: LaborShift, dealId: number): LaborShift => ({ ...s, deal_id: dealId });
const inStoreMon = 220; // 1,000 x 1.1 x 20%

test("a shift's work: Marketing by position or any shift on a marketing deal, else Catering by position, else in-store", () => {
  const mkt = new Set([9]);
  assert.equal(workKind(shift("ten", MON, "10:00", "12:00", "Marketing"), mkt), "marketing");
  assert.equal(workKind(shift("ten", MON, "10:00", "12:00", " marketing "), mkt), "marketing", "read as bj-finance reads it: trimmed, any case");
  assert.equal(workKind(onDeal(shift("ten", MON, "10:00", "12:00", "Catering"), 9), mkt), "marketing", "a marketing deal's Catering shift is never catering");
  assert.equal(workKind(onDeal(shift("ten", MON, "10:00", "12:00", "Scooper"), 9), mkt), "marketing");
  assert.equal(workKind(onDeal(shift("ten", MON, "10:00", "12:00", "Marketing"), 7), mkt), "marketing", "a Marketing shift on a catering deal");
  assert.equal(workKind(onDeal(shift("ten", MON, "10:00", "12:00", "Catering"), 7), mkt), "catering");
  assert.equal(workKind(shift("ten", MON, "10:00", "12:00", "catering"), mkt), "catering");
  assert.equal(workKind(onDeal(shift("ten", MON, "10:00", "12:00", "Scooper"), 7), mkt), null, "a store shift on a catering deal is in-store");
  assert.equal(workKind(shift("ten", MON, "10:00", "12:00", null), mkt), null);
});

test("a marketing deal: event type starting Marketing, or stage Closed Marketing Event", () => {
  assert.equal(isMarketingDeal({ event_type: "Marketing Event", stage: "Event Complete" }), true);
  assert.equal(isMarketingDeal({ event_type: "  marketing - tabling", stage: "Booked Paid" }), true);
  assert.equal(isMarketingDeal({ event_type: "Birthday Party", stage: "Closed Marketing Event" }), true);
  assert.equal(isMarketingDeal({ event_type: "Birthday Party", stage: "Event Complete" }), false);
  assert.equal(isMarketingDeal({ event_type: "Corporate (marketing budget)", stage: "Event Complete" }), false, "the event type must start with Marketing, not merely mention it");
  assert.equal(isMarketingDeal({ event_type: null, stage: null }), false);
});

test("catering and marketing shifts leave the scheduled side, hours and $, and the target does not grow for them", () => {
  const base = scheduleLabor(input({ shifts: [shift("ten", MON, "12:00", "18:00")] }));
  const l = scheduleLabor(input({
    marketingDeals: new Set([9]),
    shifts: [
      shift("ten", MON, "12:00", "18:00"), // in-store: 6h x 10
      onDeal(shift("twenty", MON, "10:00", "15:00", "Catering"), 7), // catering 5h
      onDeal(shift(null, MON, "10:00", "15:00", "Catering"), 7), // open catering 5h
      shift("twenty", "2030-10-15", "10:00", "13:00", "Marketing"), // marketing 3h, no deal
      onDeal(shift("ten", "2030-10-16", "10:00", "14:00", "Scooper"), 9), // marketing deal 4h
    ],
  }));
  assert.equal(l.hourlyHours, base.hourlyHours);
  close(l.labor.total, base.labor.total, "$ alike: no wages, no premium, no open-shift $ for the work taken out");
  close(val(l.target.dollars)!, val(base.target.dollars)!);
  close(val(l.target.hours)!, val(base.target.hours)!);
  assert.equal(l.totalHours, 6 + 5 + 5 + 3 + 4, "still in total hours");
  assert.equal(l.days[1].scheduledHours, 16, "and in the day header");
});

test("a catering deal with nobody scheduled takes nothing off and adds nothing: the line never reads a quote", () => {
  const l = scheduleLabor(input());
  close(val(l.days[1].targetDollars), inStoreMon);
  assert.equal(l.hourlyHours, 0);
  close(l.labor.total, 0);
});

test("catering work by someone with no rate or no pay type is out of the line, not listed as a gap", () => {
  const l = scheduleLabor(input({
    people: withPeople(
      { id: "norate", name: "No Rate", hourly_rate: null, pay_type: "hourly", active: true },
      { id: "unset", name: "Unset Person", hourly_rate: 12, pay_type: null, active: true },
    ),
    shifts: [shift("norate", MON, "10:00", "14:00", "Catering"), shift("unset", MON, "10:00", "14:00", "Marketing")],
  }));
  assert.equal(l.hourlyHours, 0);
  assert.deepEqual(l.labor.notCounted, []);
  assert.equal(l.labor.none, false, "nothing in the line to price is a real $0");
});

test("salaried and overhead staff on catering or marketing work stay out, as everywhere else, and are not counted as taken off", () => {
  const l = scheduleLabor(input({
    people: withPeople({ id: "ovh", name: "Over Head", hourly_rate: 40, pay_type: "hourly", active: true, overhead: true }),
    shifts: [shift("ovh", MON, "10:00", "14:00", "Catering"), shift("sal", MON, "10:00", "14:00", "Marketing")],
  }));
  close(l.labor.total, 0);
  assert.equal(l.hourlyHours, 0);
});

test("a past week worked exactly as scheduled: the line's in-store side is the Labor vs target card's, which adds the catering crew and its sales", () => {
  // Sun-Sat 2030-10-13..19. Each day: ten 12:00-17:00 in-store (5h x 10 = 50),
  // twenty 17:00-22:30 in-store (5.5h x 20 = 110, alone 4.5h out 22:30: solo 30).
  // Monday also: twenty 10:00-14:00 Catering (4h x 20 = 80, premium 1/h = 4),
  // ten 09:00-12:00 Marketing (3h x 10 = 30). In-store + delivery as projected: 1,100 a day.
  const shifts: LaborShift[] = [];
  for (const d of DATES) shifts.push(shift("ten", d, "12:00", "17:00"), shift("twenty", d, "17:00", "22:30"));
  shifts.push(onDeal(shift("twenty", MON, "10:00", "14:00", "Catering"), 7), shift("ten", MON, "09:00", "12:00", "Marketing"));
  const line = scheduleLabor(input({ shifts }));
  close(line.labor.total, 7 * (50 + 110 + 30), "in-store wages and solo close only: 1,330");
  assert.equal(line.hourlyHours, 7 * 10.5);
  close(val(line.target.dollars)!, 7 * 220, "1,100 x 20% a day");

  // The same week as the card reads it, paid exactly at those rates: 1,000 in-store and 100 delivery a day,
  // and the deal on Monday sold 600 of catering.
  const labor: LaborDayRow[] = DATES.map((day) => {
    const mon = day === MON;
    return {
      day, hours: 10.5 + (mon ? 7 : 0), wages: 160 + (mon ? 110 : 0), catering_premium: mon ? 4 : 0, solo_close: 30,
      catering_hours: mon ? 4 : 0, catering_wages: mon ? 80 : 0, marketing_hours: mon ? 3 : 0, marketing_wages: mon ? 30 : 0, training_hours: 0, training_wages: 0, concession_hours: 0, concession_wages: 0,
    };
  });
  const [card] = laborVsTarget([WEEK], {
    today: "2030-10-25", labor, sales: DATES.map((day) => ({ day, in_store: 1_000, delivery: 100 })), catering: { [MON]: 600 },
    settings: BOARD, salaries: [], salaried: [],
  });
  assert.ok(card.available, card.why.join("; "));
  close(card.inStoreSales! + card.deliverySales!, DATES.reduce((a, _, k) => a + val(line.days[k].projectedSales)!, 0), "the line's sales are the card's in-store + delivery");
  close(card.cateringCost!, (80 + 4) * 1.25, "the catering crew, all-in");
  close(card.actual!, line.labor.total * 1.25 + card.cateringCost!, "the card's actual is the line's $ plus 25% taxes and comp, plus the catering crew");
  close(card.targetDollars! - card.cateringSales! * 0.25, val(line.target.dollars)! * 1.25, "with nobody salaried the payroll target is the line's hourly goal plus the same 25%");
  close(card.hourlyHours! - card.cateringHours!, line.hourlyHours, "and the same in-store hours");
});

// ---------------------------------------------------------------------------
// Overhead staff (profiles.is_overhead, migration 45; bj-finance #692):
// not part of the payroll target, still on the schedule
// ---------------------------------------------------------------------------

// Hourly at 40, flagged overhead. Without the flag the average would be (10 + 20 + 40) / 3.
const OVERHEAD: LaborPerson = { id: "ovh", name: "Over Head", hourly_rate: 40, pay_type: "hourly", active: true, overhead: true };

test("an overhead hourly person is out of hourly labor hours and $, but in total hours and the day header", () => {
  const l = scheduleLabor(input({
    people: withPeople(OVERHEAD),
    shifts: [
      shift("ten", "2030-10-14", "12:00", "18:00"), // 6h x 10 = 60
      shift("ovh", "2030-10-14", "12:00", "18:00"), // overhead: total hours only
      shift("ovh", "2030-10-15", "10:00", "14:00", "Catering"), // overhead: no wages
      shift(null, "2030-10-16", "12:00", "16:00"), // open 4h x 15 = 60
    ],
  }));
  assert.equal(l.totalHours, 20);
  assert.equal(l.days[1].scheduledHours, 12, "the day header counts the overhead person's hours");
  assert.equal(l.hourlyHours, 10, "the hourly person's 6h and the open 4h");
  close(l.labor.wages, 60);
  close(l.labor.open, 60, "open shifts at the average without the overhead rate");
  close(l.labor.total, 120);
  assert.deepEqual(l.labor.notCounted, [], "overhead is not a gap to report");
});

test("the average active hourly rate, and so target hours, leave overhead staff out", () => {
  const without = scheduleLabor(input());
  const withOverhead = scheduleLabor(input({ people: withPeople(OVERHEAD) }));
  close(val(withOverhead.avgRate), 15);
  assert.equal(withOverhead.avgRateOver, 2);
  close(val(withOverhead.days[0].targetHours), val(without.days[0].targetHours) as number, "target hours do not move");
});

test("an overhead closer does not earn the solo-close bonus in hourly labor", () => {
  const night = "2030-10-17";
  const l = scheduleLabor(input({ people: withPeople(OVERHEAD), shifts: [shift("ovh", night, "17:00", "23:00")] }));
  close(l.labor.solo, 0);
  assert.equal(l.totalHours, 6);
});

test("an overhead person with no pay type set is left out quietly, not listed as missing a pay type", () => {
  const l = scheduleLabor(input({
    people: withPeople({ ...OVERHEAD, pay_type: null }),
    shifts: [shift("ovh", "2030-10-14", "12:00", "18:00")],
  }));
  assert.equal(l.hourlyHours, 0);
  assert.deepEqual(l.labor.notCounted, []);
});

test("not overhead is unchanged: the same person without the flag is hourly labor and in the average", () => {
  const notOverhead = { ...OVERHEAD, overhead: false };
  const l = scheduleLabor(input({ people: withPeople(notOverhead), shifts: [shift("ovh", "2030-10-14", "12:00", "18:00")] }));
  assert.equal(l.hourlyHours, 6);
  close(l.labor.wages, 240);
  close(val(l.avgRate), 23.333333, "10, 20 and 40 average 23.33");
  const unset = scheduleLabor(input({ people: withPeople({ ...OVERHEAD, overhead: undefined }), shifts: [shift("ovh", "2030-10-14", "12:00", "18:00")] }));
  close(unset.labor.wages, 240, "no flag reads as not overhead");
});

// ---------------------------------------------------------------------------
// Past weeks (bj-finance #696 fix, 2026-10-16): a pay rule (rule.*) did not
// exist before its first row, so on those days it costs nothing; a key with
// no rows at all is still missing.
// ---------------------------------------------------------------------------

const THU = "2030-10-17";
const lateRules = () => [
  ...BOARD.filter((r) => !r.key.startsWith("rule.")),
  row("rule.solo_close", 30, { min_alone_hours: 4, out_at_or_after: "22:00" }, THU),
];

test("before a pay rule's first row the rule did not exist: no solo-close bonus, and nothing listed as not counted", () => {
  const l = scheduleLabor(input({ settings: lateRules(), shifts: [shift("twenty", MON, "16:00", "23:00")] }));
  assert.deepEqual(l.labor.notCounted, []);
  close(l.labor.solo, 0, "Monday is before the solo-close rule's first row");
  close(l.labor.total, 7 * 20);
});

test("from a pay rule's first row on, it applies as before", () => {
  const l = scheduleLabor(input({ settings: lateRules(), shifts: [shift("twenty", THU, "16:00", "23:00")] }));
  assert.deepEqual(l.labor.notCounted, []);
  close(l.labor.solo, 30);
});

// ---------------------------------------------------------------------------
// Closed days (Thanksgiving 2026: the store closed 11-26 to 11-29)
// ---------------------------------------------------------------------------

test("a closed day has no in-store target, even when the store was open that day last year", () => {
  const l = scheduleLabor(input({ closedDays: new Set(["2030-10-15"]) }));
  const tue = l.days[2];
  assert.equal(tue.closed, true);
  close(val(tue.projectedSales), 0, "closed: nothing projected, whatever last year sold");
  close(val(tue.targetDollars), 0);
  close(val(tue.targetHours), 0);
  assert.equal(tue.short, null);
  close(val(l.target.dollars), 220 * 6, "the week's target is the six open days");
  assert.equal(l.days[1].closed, false);
});

test("a closed day with no last-year sales on file does not make the week's target missing", () => {
  const l = scheduleLabor(input({ inStoreByDay: lastYear(["2029-10-16"]), closedDays: new Set(["2030-10-15"]) }));
  close(val(l.days[2].targetHours), 0);
  assert.deepEqual(l.target.hours.needs, []);
  close(val(l.target.hours), (220 * 6) / 15);
});

test("catering crewed on a closed day leaves both sides alone: no target, and its shifts out of the scheduled side", () => {
  const l = scheduleLabor(input({ closedDays: new Set(["2030-10-14"]), shifts: [onDeal(shift("ten", "2030-10-14", "10:00", "20:00", "Catering"), 7)] }));
  close(val(l.days[1].projectedSales), 0);
  close(val(l.days[1].targetHours), 0);
  assert.equal(l.hourlyHours, 0);
  close(l.labor.total, 0);
});

// ---------------------------------------------------------------------------
// Training (the owner, 2026-12-10): its own shift type and budget, out of the
// labor line. Trainee and trainer both count; salaried staff do not.
// ---------------------------------------------------------------------------

test("Training shifts leave the labor line, and neither trainer nor trainee keeps a closer from closing alone", () => {
  assert.equal(workKind({ ...shift("ten", MON, "10:00", "12:00", " training "), deal_id: 9 }, new Set([9])), "training", "whatever deal it is on");
  const closer = shift("ten", MON, "16:00", "23:00"); // 7h x 10, alone, out after 22:00: + 30
  const l = scheduleLabor(input({
    shifts: [closer, shift("twenty", MON, "17:00", "23:30", "Training"), shift(null, MON, "17:00", "23:30", "Training")],
  }));
  close(l.hourlyHours, 7);
  close(l.labor.total, 70 + 30);
  assert.equal(l.totalHours, 7 + 6.5 + 6.5, "still in total hours");
});

test("a month's training: trainee and trainer at their own rates, an open shift at the average, salaried and overhead out", () => {
  const people = withPeople({ id: "ovh", name: "Over Head", hourly_rate: 40, pay_type: "hourly", active: true, overhead: true });
  const t = trainingMonth("2030-10", [
    shift("ten", MON, "10:00", "14:00", "Training"), // trainee 4h x 10
    shift("twenty", MON, "10:00", "14:00", "Training"), // trainer 4h x 20
    shift(null, MON, "10:00", "12:00", "Training"), // open 2h x 15
    shift("sal", MON, "10:00", "14:00", "Training"), // the GM trains: no draw on the budget
    shift("ovh", MON, "10:00", "14:00", "Training"),
    shift("ten", MON, "15:00", "18:00"), // not training
    shift("ten", "2030-11-01", "10:00", "14:00", "Training"), // next month
  ], people, [row("budget.training", 500), row("budget.training", 400, {}, "2030-10-20"), row("budget.training", 900, {}, "2030-11-01")]);
  assert.deepEqual(t, { month: "2030-10", hours: 10, dollars: 150, budget: 400, notCounted: [], offBudget: ["Sal Salaried (salaried, 4.0h)", "Over Head (overhead, 4.0h)"] });
});

test("a month's training says what it cannot price, and that no budget is set", () => {
  const people = new Map<string, LaborPerson>([["new", { id: "new", name: "New Hire", hourly_rate: null, pay_type: "hourly", active: true }]]);
  const t = trainingMonth("2030-10", [
    shift("new", MON, "10:00", "14:00", "Training"),
    shift("gone", MON, "10:00", "11:00", "Training"),
    shift(null, MON, "10:00", "12:00", "Training"),
  ], people, []);
  assert.deepEqual(t, {
    month: "2030-10", hours: 6, dollars: 0, budget: null,
    notCounted: ["New Hire: no hourly rate (4.0h)", "open shifts: no hourly rate (2.0h)", "Someone not on the Team page: pay type not set on the Team page (1.0h)"],
    offBudget: [],
  });
});

test("a person with no pay type set is named, and never draws on the training budget", () => {
  const people = new Map<string, LaborPerson>([["mgr", { id: "mgr", name: "A Manager", hourly_rate: 12, pay_type: null, active: true }]]);
  const t = trainingMonth("2030-10", [shift("mgr", MON, "10:00", "14:00", "Training"), shift("mgr", MON, "15:00", "16:00", "Training")], people, []);
  assert.deepEqual(t, { month: "2030-10", hours: 0, dollars: 0, budget: null, notCounted: ["A Manager: pay type not set on the Team page (5.0h)"], offBudget: [] });
});

// ---------------------------------------------------------------------------
// Concessions (the owner, 2026-12-26): its own shift type, read against the
// event's own sales on Labor vs target, so out of the labor line.
// ---------------------------------------------------------------------------

test("a Concessions shift is concessions work even on a marketing deal", () => {
  assert.equal(workKind({ ...shift("ten", MON, "10:00", "12:00", " concessions "), deal_id: 9 }, new Set([9])), "concessions");
});

test("Concessions shifts leave the labor line and stay in total hours", () => {
  const l = scheduleLabor(input({ shifts: [shift("ten", MON, "10:00", "17:00"), shift("twenty", MON, "10:00", "14:00", "Concessions")] }));
  close(l.hourlyHours, 7);
  close(l.labor.total, 70);
  close(l.totalHours, 11);
});

test("a closer is still closing alone while someone else works a Concessions shift", () => {
  const l = scheduleLabor(input({ shifts: [shift("ten", MON, "16:00", "23:00"), shift("twenty", MON, "17:00", "23:30", "Concessions")] }));
  close(l.labor.total, 100); // 7h x 10, and the $30 for closing alone
});
