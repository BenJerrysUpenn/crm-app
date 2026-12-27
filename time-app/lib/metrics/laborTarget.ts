// Labor vs target (bj-finance #696, spec by Alina 2026-10-13; all labor
// against the payroll target, Alina 2026-11-18): for each Sunday-to-Saturday
// week on offer (weekRange.ts: from the first week under Withers to this
// one), what was sold, what all of the store's labor cost all-in, and how far
// that sits from the payroll target. It is the same test the Targets tab
// sets: total payroll (salaried and hourly, with taxes and comp) at the
// payroll target % of total sales.
//
//   Sales                 in-store + delivery + catering, each day:
//                           in-store  public.sales_daily_in_store.in_store
//                                     (migration 41: register and online
//                                     pickup);
//                           delivery  the same table's delivery (migration
//                                     61). The scoopers make the delivery
//                                     orders, so their sales count (Alina,
//                                     2026-11-18);
//                           catering  booked deals by event date, before
//                                     tax (catering.ts cateringByDay);
//                         A day with no in-store or no delivery figure on
//                         file makes the week's sales not available.
//   Hourly labor          wages + catering premium + solo close as QBO paid
//                         them (public.labor_daily_actuals, migration 46:
//                         hourly, non-overhead staff, a pay period's dollars
//                         spread over its days by hours), catering crews
//                         included, less the day's marketing wages (migration
//                         60), training wages (migration 62) and concession
//                         wages (migration 64), plus employer taxes and workers' comp at the
//                         control board's hourly rate in force on the day
//                         (FICA + FUTA + PA UC + WC, no caps: hourlyLoad).
//   Marketing work        never in it: marketing has its own budget (Alina,
//                         2026-11-16) and no sales of its own. Each day's
//                         marketing_hours and marketing_wages (modules/
//                         labor_days.py) come off at the hours worked.
//   Training              never in it: training has its own budget and does
//                         "not count against labor ratios" (the owner,
//                         2026-12-10). Each day's training_hours and
//                         training_wages (migration 62: the trainee's and the
//                         trainer's Training shifts) come off the same way.
//   Concessions           never in it, sales or crew: an event is read on its
//                         own (the owner, 2026-12-26). Its crew is each day's
//                         concession_hours and concession_wages (migration 64:
//                         hourly staff's Concessions shifts), with taxes and
//                         comp; its sales are the event's net sales
//                         (public.concession_events, the revision in force
//                         today) spread evenly over its days, the estimate
//                         until the actual is entered (isConcessionActual).
//                         A salaried manager working an event stays in the
//                         salaried labor here: their pay is never held
//                         against the event.
//   Salaried labor        the board's fixed payroll in force on the day (the
//                         people salaried that day, inFixedPayroll: salary +
//                         employer taxes with caps + comp), a 365th a day,
//                         on the days the shop was open.
//   Closed-day salary     the same on a day the shop was shut (a Targets-tab
//                         closed day, store_hours_exceptions, or a "Business
//                         closed" note). It is still paid, so the card's
//                         totals count it, but the week's own % is the days
//                         it was open (Alina, 2026-12-09: "just make it out of
//                         the open days"). A weekday the season closes every
//                         week is not set apart here: its salary stays in the open-day figures.
//   Actual $              hourly labor + salaried labor (open days).
//   Actual %              actual $ / sales.
//   Target %              the board's total payroll target in force on each
//                         day (target.payroll_pct), sales-weighted over the
//                         days; without the week's sales it shows only when
//                         it is the same all week.
//   Variance $            actual $ - target % x sales. Above zero is over.
//   Variance hours        variance $ at the week's own hourly cost per hour
//                         (hourly labor / hours paid less marketing,
//                         training and concession hours): hourly hours are what the
//                         schedule can change.
//
// A week counts only when it is over and all seven of its days have a
// labor_daily_actuals row with its catering, marketing, training and
// concessions split, and sales on file; otherwise it is not available, never zero. Nothing is
// estimated from punches or the schedule.
//
// The same weeks feed weekly LER (feed.ts weeklyLer), with marketing work,
// training and concessions put back: LER is the whole business's labor.
//
// Pure, so `node --test` runs it.

import { boardOn } from "../controlBoard/board.ts";
import type { Derived } from "../controlBoard/math.ts";
import type { SalaryRow, SettingRow } from "../controlBoard/settings.ts";
import type { SalariedProfile } from "../controlBoard/load.ts";
import { resolveOpenWindow, type ClosedDateRange, type StoreHoursException } from "../coverage.ts";
import { addDays, eachDay } from "./dates.ts";
import { concessionSalesByDay, isConcessionActual, type ConcessionDays, type ConcessionRevision } from "./laborPlanning.ts";
import { laborWeekStarts } from "./weekRange.ts";

/**
 * A row of public.labor_daily_actuals, as the card reads it. The catering
 * split (migration 59), the marketing split (migration 60), the training
 * split (migration 62) and the concessions split (migration 64) are null on a day bj-finance has not split yet.
 */
export type LaborDayRow = {
  day: string;
  hours: number;
  wages: number;
  catering_premium: number;
  solo_close: number;
  catering_hours: number | null;
  catering_wages: number | null;
  marketing_hours: number | null;
  marketing_wages: number | null;
  training_hours: number | null;
  training_wages: number | null;
  concession_hours: number | null;
  concession_wages: number | null;
};
/** A one-off day the shop was shut: a store_hours_exceptions closed day or a day under a "Business closed" note. */
export type ClosedDay = { date: string; label: string | null };
/** A row of public.sales_daily_in_store, as the card reads it: delivery null when not on file. */
export type SalesDayRow = { day: string; in_store: number; delivery: number | null };

export type LaborTargetInputs = {
  today: string;
  labor: LaborDayRow[];
  sales: SalesDayRow[];
  /** Booked catering sales by event day (cateringByDay); a day with none is absent. */
  catering: Record<string, number>;
  /** Every concession event as it stands today: its revision in force (none when absent). */
  concessions?: ConcessionRevision[];
  /** Every control_settings and profile_salaries row (all dates), and everyone in fixed payroll. */
  settings: SettingRow[];
  salaries: SalaryRow[];
  salaried: SalariedProfile[];
  /** One-off days the shop was shut (none when absent). */
  closedDays?: ClosedDay[];
};

export type LaborTargetWeek = {
  /** Sunday. */
  start: string;
  /** Saturday. */
  end: string;
  /** Labor, sales and target all known: every column has a number. */
  available: boolean;
  /** Why something in the row is not available, in words. */
  why: string[];
  /** In-store + delivery + catering. */
  sales: number | null;
  inStoreSales: number | null;
  deliverySales: number | null;
  cateringSales: number | null;
  /** Concession events' net sales on the week's days; not in the sales. */
  concessionSales: number | null;
  /** The events among them still at their expected sales, the actual not entered yet. */
  concessionEstimates?: string[];
  /** Hourly staff's hours on Concessions shifts, as the clocks recorded them. */
  concessionHours: number | null;
  /** What that crew cost all-in (wages + taxes and comp); not in the actual. */
  concessionCost: number | null;
  /** Hours paid, catering, marketing, training and concessions included. */
  hours: number | null;
  /** Hourly hours that count: hours paid less marketing, training and concession hours. */
  hourlyHours: number | null;
  /** Hourly labor all-in (wages + premium + solo, less marketing, training and concessions, with taxes and comp). */
  hourly: number | null;
  /** Salaried labor all-in: the board's fixed payroll for the week's open days. */
  salaried: number | null;
  /** The week's days the shop was shut. */
  closedDays?: ClosedDay[];
  /** Salaried labor all-in on those days: still paid, counted in the card's totals, not in the week's %. */
  closedSalary?: number | null;
  /** That salary in hours at the week's hourly cost per hour, as variance hours are; null when they are. */
  closedSalaryHours?: number | null;
  /** Hours worked on catering, as the clocks recorded them (counted). */
  cateringHours: number | null;
  /** What that catering work cost all-in (wages + premium + taxes and comp); counted in hourly. */
  cateringCost: number | null;
  /** Hours worked on marketing, as the clocks recorded them. */
  marketingHours: number | null;
  /** What that marketing work cost all-in (wages + taxes and comp); not in the actual. */
  marketingOffset: number | null;
  /** Hours spent training, trainees and trainers, as the clocks recorded them. */
  trainingHours: number | null;
  /** What that training cost all-in (wages + taxes and comp); not in the actual. */
  trainingOffset: number | null;
  /** All labor all-in on the open days: hourly + salaried. */
  actual: number | null;
  actualPct: number | null;
  /** The payroll target % when it is the same all week. */
  goalPct: Derived;
  /** The target for the week (sales-weighted over its days). */
  targetPct: Derived;
  targetDollars: number | null;
  varianceDollars: number | null;
  varianceHours: number | null;
};

/** The days the card can need on `today`: from the first week on offer to the Saturday of this one. */
export function laborWindow(today: string): { from: string; to: string } {
  const starts = laborWeekStarts(today);
  return { from: starts[0], to: addDays(starts[starts.length - 1], 6) };
}

/**
 * The one-off days the shop was shut between `from` and `to`, oldest first: a
 * closed store_hours_exceptions row (a Targets-tab closed day) or a day under
 * a "Business closed" note, resolved as every other reader resolves them
 * (resolveOpenWindow: a note wins and names the day). No store-hours rows go
 * in, so a weekday the store closes every week is not set apart.
 */
export function closedDaysIn(from: string, to: string, exceptions: StoreHoursException[], ranges: ClosedDateRange[]): ClosedDay[] {
  return eachDay(from, to).flatMap((date) => {
    const w = resolveOpenWindow(date, [], exceptions, ranges);
    return w.state === "closed" ? [{ date, label: w.label ?? null }] : [];
  });
}

/** Fixed payroll is a year's cost: a day carries a 365th of it. */
export const DAYS_A_YEAR = 365;

const missing = (...needs: string[]): Derived => ({ value: null, needs: [...new Set(needs)] });
const known = (value: number): Derived => ({ value, needs: [] });
const same = (a: number, b: number) => Math.abs(a - b) < 1e-12;
const sum = <T,>(xs: T[], f: (x: T, k: number) => number) => xs.reduce((a, x, k) => a + f(x, k), 0);

export const WHY = {
  notOver: "the week is not over yet",
  rates: "payroll tax and workers' comp rates not set on the control board",
  fixed: (needs: string[]) => `salaried payroll needs ${needs.join(", ")}`,
  labor: (n: number) => `hourly payroll on file for ${n} of 7 days`,
  split: (unsplit: number) => `catering, marketing, training and concessions work not yet split out of the payroll for ${unsplit} of 7 days`,
  sales: (n: number) => `in-store sales on file for ${n} of 7 days`,
  delivery: (n: number) => `delivery sales on file for ${n} of 7 days`,
  varying: "the week's sales (the target changed during the week)",
  noHourlyHours: "no hourly hours left once the marketing work, training and concessions are taken off",
  noHourlyLabor: "hourly labor is zero or less once the marketing work, training and concessions are taken off",
} as const;

function week(
  start: string,
  i: LaborTargetInputs,
  labor: Map<string, LaborDayRow>,
  sales: Map<string, SalesDayRow>,
  closedOn: Map<string, ClosedDay>,
  concessions: ConcessionDays<ConcessionRevision>,
): LaborTargetWeek {
  const days = eachDay(start, addDays(start, 6));
  const closedDays = days.flatMap((d) => (closedOn.has(d) ? [closedOn.get(d)!] : []));
  const end = days[6];
  const over = end < i.today;
  const why: string[] = [];
  if (!over) why.push(WHY.notOver);

  // The board in force on each day: the payroll target, the hourly tax and comp rate, fixed payroll.
  const boards = days.map((d) => boardOn(d, i.settings, i.salaries, i.salaried));
  const goals = boards.map((b) => b.payrollTargetPct);
  const loads = boards.map((b) => b.hourlyLoad);
  const fixed = boards.map((b) => b.fixedPayroll);

  // Labor: all seven days paid and on file, split, and the week over.
  const laborRows = days.map((d) => labor.get(d));
  const laborDays = laborRows.filter(Boolean).length;
  if (over && laborDays < 7) why.push(WHY.labor(laborDays));
  let hours: number | null = null;
  let hourlyHours: number | null = null;
  let hourly: number | null = null;
  let salaried: number | null = null;
  let closedSalary: number | null = null;
  let cateringHours: number | null = null;
  let cateringCost: number | null = null;
  let marketingHours: number | null = null;
  let marketingOffset: number | null = null;
  let trainingHours: number | null = null;
  let trainingOffset: number | null = null;
  let concessionHours: number | null = null;
  let concessionCost: number | null = null;
  if (over && laborDays === 7) {
    const rows = laborRows as LaborDayRow[];
    hours = sum(rows, (r) => r.hours);
    const split = rows.filter(
      (r) =>
        r.catering_hours != null && r.catering_wages != null && r.marketing_hours != null && r.marketing_wages != null &&
        r.training_hours != null && r.training_wages != null && r.concession_hours != null && r.concession_wages != null,
    ).length;
    if (split < 7) why.push(WHY.split(7 - split));
    const ratesSet = loads.every((l) => l.value != null);
    if (!ratesSet) why.push(WHY.rates);
    const fixedNeeds = [...new Set(fixed.flatMap((f) => f.needs))];
    if (fixedNeeds.length && ratesSet) why.push(WHY.fixed(fixedNeeds));
    if (split === 7) {
      cateringHours = sum(rows, (r) => r.catering_hours!);
      marketingHours = sum(rows, (r) => r.marketing_hours!);
      trainingHours = sum(rows, (r) => r.training_hours!);
      concessionHours = sum(rows, (r) => r.concession_hours!);
      hourlyHours = hours - marketingHours - trainingHours - concessionHours;
    }
    if (ratesSet && split === 7) {
      const load = (k: number) => 1 + loads[k].value!;
      cateringCost = sum(rows, (r, k) => (r.catering_wages! + r.catering_premium) * load(k));
      marketingOffset = sum(rows, (r, k) => r.marketing_wages! * load(k));
      trainingOffset = sum(rows, (r, k) => r.training_wages! * load(k));
      concessionCost = sum(rows, (r, k) => r.concession_wages! * load(k));
      hourly = sum(rows, (r, k) => (r.wages - r.marketing_wages! - r.training_wages! - r.concession_wages! + r.catering_premium + r.solo_close) * load(k));
    }
    if (!fixedNeeds.length) {
      salaried = sum(fixed, (f, k) => (closedOn.has(days[k]) ? 0 : f.value! / DAYS_A_YEAR));
      closedSalary = sum(fixed, (f, k) => (closedOn.has(days[k]) ? f.value! / DAYS_A_YEAR : 0));
    }
  }
  const actual = hourly != null && salaried != null ? hourly + salaried : null;

  // Sales: in-store and delivery on file for all seven days, and the week over.
  const salesRows = days.map((d) => sales.get(d));
  const inStoreDays = salesRows.filter(Boolean).length;
  const deliveryDays = salesRows.filter((r) => r?.delivery != null).length;
  if (over && inStoreDays < 7) why.push(WHY.sales(inStoreDays));
  else if (over && deliveryDays < 7) why.push(WHY.delivery(deliveryDays));
  const salesKnown = over && deliveryDays === 7;
  const daySales = days.map((d, k) => (salesKnown ? salesRows[k]!.in_store + salesRows[k]!.delivery! + (i.catering[d] ?? 0) : 0));
  const inStoreSales = salesKnown ? sum(salesRows, (r) => r!.in_store) : null;
  const deliverySales = salesKnown ? sum(salesRows, (r) => r!.delivery!) : null;
  const cateringSales = salesKnown ? sum(days, (d) => i.catering[d] ?? 0) : null;
  const concessionSales = salesKnown ? sum(days, (d) => concessions.get(d)?.sales ?? 0) : null;
  const concessionEstimates = salesKnown
    ? [...new Set(days.flatMap((d) => concessions.get(d)?.events ?? []).filter((e) => !isConcessionActual(e)).map((e) => e.name))]
    : [];
  const weekSales = salesKnown ? sum(daySales, (v) => v) : null;

  // The target: each day's sales at that day's target, or one % when it held all week.
  const targetNeeds = [...new Set(goals.flatMap((g) => g.needs))];
  const steady = !targetNeeds.length && goals.every((g) => same(g.value!, goals[0].value!));
  let targetPct: Derived;
  let targetDollars: number | null = null;
  if (targetNeeds.length) targetPct = missing(...targetNeeds);
  else if (weekSales != null && weekSales > 0) {
    targetDollars = sum(daySales, (v, k) => v * goals[k].value!);
    targetPct = known(targetDollars / weekSales);
  } else if (steady) targetPct = known(goals[0].value!);
  else targetPct = missing(WHY.varying);
  const goalPct: Derived = targetNeeds.length ? missing(...targetNeeds) : steady ? known(goals[0].value!) : missing(WHY.varying);

  const actualPct = actual != null && weekSales != null && weekSales > 0 ? actual / weekSales : null;
  const varianceDollars = actual != null && targetDollars != null ? actual - targetDollars : null;
  if (actual != null && hourlyHours != null && !(hourlyHours > 0)) why.push(WHY.noHourlyHours);
  else if (actual != null && hourlyHours != null && !(hourly! > 0)) why.push(WHY.noHourlyLabor);
  // Dollars to hours at the week's hourly cost per hour.
  const perHour = hourlyHours != null && hourlyHours > 0 && hourly! > 0 ? hourly! / hourlyHours : null;
  const varianceHours = varianceDollars != null && perHour != null ? varianceDollars / perHour : null;
  const closedSalaryHours = closedSalary != null && perHour != null ? closedSalary / perHour : null;

  return {
    start,
    end,
    available: varianceHours != null,
    why,
    sales: weekSales,
    inStoreSales,
    deliverySales,
    cateringSales,
    concessionSales,
    concessionEstimates,
    concessionHours,
    concessionCost,
    hours,
    hourlyHours,
    hourly,
    salaried,
    closedDays,
    closedSalary,
    closedSalaryHours,
    cateringHours,
    cateringCost,
    marketingHours,
    marketingOffset,
    trainingHours,
    trainingOffset,
    actual,
    actualPct,
    goalPct,
    targetPct,
    targetDollars,
    varianceDollars,
    varianceHours,
  };
}

/** The card's rows for the weeks starting on `starts` (Sundays). */
export function laborVsTarget(starts: string[], i: LaborTargetInputs): LaborTargetWeek[] {
  const labor = new Map(i.labor.map((r) => [r.day, r]));
  const sales = new Map(i.sales.map((r) => [r.day, r]));
  const closedOn = new Map((i.closedDays ?? []).map((c) => [c.date, c]));
  const concessions = concessionSalesByDay(i.concessions ?? []);
  return starts.map((start) => week(start, i, labor, sales, closedOn, concessions));
}

/**
 * Concession events on their own over `weeks`: hourly crew all-in over net
 * sales, whole weeks added up, so an event across a weekend reads as one. Only
 * weeks with a crew set apart count: a show crewed on Catering shifts has no
 * crew to read. A crew in a week with no concession sales (set-up the Saturday
 * before a show, pack-out the Sunday after) counts when the week beside it
 * counts; on its own it has no show to be read against. `estimates` names, once each, the events in those weeks still at
 * their expected sales. Null when none.
 */
export function concessionsAlone(weeks: LaborTargetWeek[]): { sales: number; cost: number; pct: number; estimates: string[] } | null {
  const crewed = weeks.filter((w) => w.concessionHours && w.concessionCost != null);
  const on = crewed.filter((w) => w.concessionSales);
  const showWeeks = new Set(on.map((w) => w.start));
  const beside = crewed.filter((w) => w.concessionSales === 0 && [-7, 7].some((d) => showWeeks.has(addDays(w.start, d))));
  const sales = sum(on, (w) => w.concessionSales!);
  const cost = sum([...on, ...beside], (w) => w.concessionCost!);
  return sales > 0 ? { sales, cost, pct: cost / sales, estimates: [...new Set(on.flatMap((w) => w.concessionEstimates ?? []))] } : null;
}
