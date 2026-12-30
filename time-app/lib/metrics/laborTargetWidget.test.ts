// The Labor vs target card (bj-finance #696) as the Metrics page draws it:
// the board rendered to HTML with one saved view holding the card. Pins the
// week range picker (the chosen range, else the default range; a view saved
// under the old month picker shows that month's weeks), the chart with
// its totals over complete weeks, the table behind "Show numbers", and that a
// week without its numbers reads n/a with the reason, never $0. Invented
// figures; crm-app is public.
//
//   npm test

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import { loadAppModule } from "../testing/fakeSupabase.ts";
import type { LaborTargetWeek } from "./laborTarget.ts";
import type { WeekRange } from "./weekRange.ts";
import { cleanWidgets } from "./views.ts";
import type { MetricsData } from "./load.ts";
import type { WidgetSettings } from "./widgets.ts";

const require = createRequire(import.meta.url);
const React = require("react") as typeof import("react");
const { renderToStaticMarkup } = require("react-dom/server") as typeof import("react-dom/server");

const { default: MetricsBoard } = await loadAppModule<{ default: (p: Record<string, unknown>) => React.ReactElement }>(
  "components/metrics/MetricsBoard.tsx",
);
const { LaborTargetTable } = await loadAppModule<{ LaborTargetTable: (p: { weeks: LaborTargetWeek[]; range: WeekRange }) => React.ReactElement }>(
  "components/metrics/widgets.tsx",
);

const pct = (v: number | null) => ({ value: v, needs: v == null ? ["Total payroll target"] : [] });

function wk(start: string, end: string, over: Partial<LaborTargetWeek> = {}): LaborTargetWeek {
  return {
    start, end, available: true, why: [], sales: 4_800, inStoreSales: 3_900, deliverySales: 600, cateringSales: 300, concessionSales: 0, hours: 70, hourlyHours: 70,
    hourly: 1_050, salaried: 350, cateringHours: 0, cateringCost: 0, marketingHours: 0, marketingOffset: 0, trainingHours: 0, trainingOffset: 0, concessionHours: 0, concessionCost: 0,
    actual: 1_400, actualPct: 1_400 / 4_800, goalPct: pct(0.25), targetPct: pct(0.25), targetDollars: 1_200, varianceDollars: 200, varianceHours: 10, ...over,
  };
}

const PENDING = {
  available: false, why: ["the week is not over yet"], sales: null, inStoreSales: null, deliverySales: null, cateringSales: null, concessionSales: null, hourly: null, salaried: null, actual: null, actualPct: null, targetDollars: null, varianceDollars: null, varianceHours: null };

/** Every week on offer, oldest first: Sep 1, then Sep 29 to Nov 3 (the first part of Sep left out to keep it short). */
const WEEKS: LaborTargetWeek[] = [
  wk("2030-09-01", "2030-09-07", { sales: 9_999 }),
  wk("2030-09-29", "2030-10-05", { sales: 6_000, actual: 1_500, actualPct: 0.25, targetDollars: 1_500, varianceDollars: 0, varianceHours: 0 }),
  wk("2030-10-06", "2030-10-12"),
  wk("2030-10-13", "2030-10-19", { varianceDollars: -40, varianceHours: -2, cateringHours: 10, cateringCost: 312.5, marketingHours: 6, marketingOffset: 112.5 }),
  wk("2030-10-20", "2030-10-26", {
    available: false, why: ["delivery sales on file for 6 of 7 days"], sales: null, inStoreSales: null, deliverySales: null, cateringSales: null, concessionSales: null,
    actualPct: null, targetDollars: null, varianceDollars: null, varianceHours: null,
  }),
  wk("2030-10-27", "2030-11-02", {
    available: false, why: ["hourly payroll on file for 5 of 7 days"], hours: null, hourlyHours: null, hourly: null, salaried: null,
    actual: null, actualPct: null, varianceDollars: null, varianceHours: null,
  }),
  wk("2030-11-03", "2030-11-09", PENDING),
];
const DEFAULT: WeekRange = { from: "2030-10-06", to: "2030-10-27" };

function render(settings: Partial<WidgetSettings> & { month?: string }, laborTarget: MetricsData["laborTarget"] = { weeks: WEEKS, defaultRange: DEFAULT }): string {
  const data = {
    today: "2030-11-05", targets: [], catering: null, ar: null, labour: null, forward: null, leads: null, outreach: null, quotes: null,
    laborTarget, laborPlanning: null, feed: { status: "not_enabled" }, passRuns: { status: "not_enabled" }, queueDays: { status: "not_enabled" }, problems: [],
  } as MetricsData;
  // As the page loads a saved view: cleaned.
  const view = { id: "v1", name: "Labor", position: 0, widgets: cleanWidgets([{ id: "w1", metric: "labor_vs_target", settings: { period: "mtd", ...settings } }]) };
  return renderToStaticMarkup(React.createElement(MetricsBoard, { data, initial: { mode: "server", views: [view], activeId: "v1" }, userId: "u1" }));
}

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&rsquo;/g, "'").replace(/\s+/g, " ");

const table = (range: WeekRange) =>
  text(renderToStaticMarkup(React.createElement(LaborTargetTable, { weeks: WEEKS.filter((w) => w.start >= range.from && w.start <= range.to), range })));
const options = (html: string, id: string) => [...(html.match(new RegExp(`<select id="${id}"[^>]*>(.*?)</select>`))?.[1] ?? "").matchAll(/<option value="([^"]+)"/g)].map((m) => m[1]);
const selected = (html: string, id: string) => html.match(new RegExp(`<select id="${id}"[^>]*>.*?<option value="([^"]+)" selected=""`))?.[1];

test("unset, the card shows the default range, and the picker offers every week on file at both ends", () => {
  const html = render({});
  assert.match(html, /<select id="from-w1"[^>]*>/);
  assert.match(html, /<select id="to-w1"[^>]*>/);
  assert.equal(selected(html, "from-w1"), "2030-10-06");
  assert.equal(selected(html, "to-w1"), "2030-10-27");
  const all = WEEKS.map((w) => w.start);
  assert.deepEqual(options(html, "from-w1"), all);
  assert.deepEqual(options(html, "to-w1"), all);
  // Each week is named by its Sunday.
  assert.match(html, /<option value="2030-09-29">Sep 29<\/option>/);
  assert.match(html, /aria-label="Weeks for Labor vs target"/);
});

test("the card is a chart of actual % against the target line, over-target weeks keyed, the table behind Show numbers", () => {
  const html = render({});
  const t = text(html);
  assert.match(html, /<canvas[^>]*role="img"[^>]*aria-label="All labor as a share of sales, weeks of Oct 6 to Oct 27 by their Sunday, against the payroll target/);
  assert.match(t, /Actual % Target % Over target/);
  assert.match(html, /aria-expanded="false"[^>]*aria-label="Show numbers: All labor as a share of sales/);
  // The table is not drawn until asked for.
  assert.doesNotMatch(t, /Week Sales In-store Delivery/);
});

test("the totals count complete weeks only and say how many", () => {
  const t = text(render({}));
  // Two complete weeks of four: ($1,400 + $1,400) / ($4,800 + $4,800); variance +$200 − $40.
  assert.match(t, /Actual %, complete weeks 29\.2% 2 of 4 weeks complete/);
  assert.match(t, /Target % 25\.0% payroll target, same weeks/);
  assert.match(t, /Over target \+\$160 all labor vs target \$/);
  assert.match(t, /Variance hours \+8 h at each week.s hourly cost per hour/);
});

test("a range with no complete week says so instead of a chart, and keeps its reasons", () => {
  const html = render({ from: "2030-11-03", to: "2030-11-03" });
  const t = text(html);
  assert.match(t, /No week of Nov 3 has its numbers yet \(0 of 1 week complete\)\./);
  assert.doesNotMatch(html, /<canvas/);
  assert.doesNotMatch(t, /Actual %, complete weeks/);
  assert.match(t, /Nov 3: the week is not over yet/);
  assert.match(t, /Show numbers/);
});

test("a range across months covers every week in it: tiles and one muted n/a line per n/a week", () => {
  const html = render({ from: "2030-09-01", to: "2030-11-03" });
  const t = text(html);
  assert.match(html, /weeks of Sep 1 to Nov 3 by their Sunday/);
  // Four complete weeks: (1,400 + 1,500 + 1,400 + 1,400) / (9,999 + 6,000 + 4,800 + 4,800).
  assert.match(t, /Actual %, complete weeks 22\.3% 4 of 7 weeks complete/);
  assert.match(t, /Over target \+\$360/);
  assert.match(t, /Oct 20: delivery sales on file for 6 of 7 days/);
  assert.match(t, /Oct 27: hourly payroll on file for 5 of 7 days/);
  assert.match(t, /Nov 3: the week is not over yet/);
  // Catering is in the table now, not under the chart.
  assert.doesNotMatch(t, /catering crew billed to clients/);
});

test("the table behind Show numbers is the week-by-week table: sales by stream, all labor as hourly + salaried, catering crew counted, marketing taken off", () => {
  const t = table(DEFAULT);
  assert.match(
    t,
    /Week Sales In-store Delivery Catering All labor Hourly Salaried Salary on closed days Actual % Target % Variance \$ Variance hours Catering crew \(counted\) Marketing work taken off Training taken off Concession sales Concession crew Concession labor %/,
  );
  // No catering crew or marketing work: both columns are blank.
  assert.match(t, /Oct 6–12 \$4,800 \$3,900 \$600 \$300 \$1,400 \$1,050 \$350 29\.2% 25\.0% \+\$200 \+10 h Oct 13/);
  assert.match(t, /Oct 13–19 \$4,800 \$3,900 \$600 \$300 \$1,400 \$1,050 \$350 29\.2% 25\.0% −\$40 −2 h 10 h, \$313 all-in 6 h, \$113 all-in/);
  // A week without its delivery has no sales in any column, concession sales included.
  assert.match(t, /Oct 20–26 n\/a n\/a n\/a n\/a \$1,400 \$1,050 \$350 n\/a 25\.0% n\/a n\/a n\/a Oct 27/);
});

test("the marketing column stays blank for a week whose marketing hours or $ are not on file", () => {
  const weeks = [
    wk("2030-10-06", "2030-10-12", { marketingHours: 6, marketingOffset: null }),
    wk("2030-10-13", "2030-10-19", { marketingHours: null, marketingOffset: 112.5 }),
  ];
  const t = text(renderToStaticMarkup(React.createElement(LaborTargetTable, { weeks, range: { from: "2030-10-06", to: "2030-10-13" } })));
  assert.match(t, /Oct 6–12 \$4,800 \$3,900 \$600 \$300 \$1,400 \$1,050 \$350 29\.2% 25\.0% \+\$200 \+10 h Oct 13–19/);
  assert.doesNotMatch(t, /h, \$|all-in \$|NaN|null/);
});

test("the card says marketing work still comes off at the hours worked, with its own budget (Alina, 2026-11-16, kept 2026-11-18)", () => {
  const t = text(render({}));
  assert.match(t, /Marketing work \(punches on Marketing shifts and on any shift of a marketing deal\) has its own budget and no sales of its own,\s+so it is taken off at the hours worked/);
  assert.match(t, /Show numbers. lists each week.s catering crew cost \(counted\) and marketing work \(taken off\)/);
});

test("the catering column stays blank for a week whose catering hours or $ are not on file", () => {
  const weeks = [
    wk("2030-10-06", "2030-10-12", { cateringHours: 10, cateringCost: null }),
    wk("2030-10-13", "2030-10-19", { cateringHours: null, cateringCost: 312.5 }),
  ];
  const t = text(renderToStaticMarkup(React.createElement(LaborTargetTable, { weeks, range: { from: "2030-10-06", to: "2030-10-13" } })));
  assert.match(t, /Oct 6–12 \$4,800 \$3,900 \$600 \$300 \$1,400 \$1,050 \$350 29\.2% 25\.0% \+\$200 \+10 h Oct 13–19/);
  assert.doesNotMatch(t, /h, \$|all-in \$|NaN|null/);
});

test("with every week in range complete, nothing sits under the chart but Show numbers and the method", () => {
  const html = render({ from: "2030-09-29", to: "2030-10-13" });
  const t = text(html);
  assert.match(t, /3 of 3 weeks complete/);
  assert.doesNotMatch(html, /Weeks not available/);
  assert.doesNotMatch(t, /catering crew billed/);
  assert.doesNotMatch(t, /not over yet|on file for/);
});

test("a week without its payroll reads n/a with the reason, never $0", () => {
  assert.match(table(DEFAULT), /Oct 27–Nov 2 \$4,800 \$3,900 \$600 \$300 n\/a n\/a n\/a n\/a 25\.0% n\/a n\/a/);
  const t = text(render({}));
  assert.match(t, /Oct 27: hourly payroll on file for 5 of 7 days/);
  assert.doesNotMatch(t, /\$0\b/);
});

test("a chosen range is shown; one past the weeks on file is cut to them; one wholly outside falls back to the default", () => {
  const sep = render({ from: "2030-09-01", to: "2030-09-29" });
  assert.match(sep, /weeks of Sep 1 to Sep 29/);
  assert.equal(selected(sep, "from-w1"), "2030-09-01");
  assert.equal(selected(sep, "to-w1"), "2030-09-29");
  assert.match(render({ from: "2030-10-27", to: "2030-12-29" }), /weeks of Oct 27 to Nov 3/);
  assert.match(render({ from: "2029-01-07", to: "2029-02-04" }), /weeks of Oct 6 to Oct 27/);
});

test("one month menu: Custom, then each month on file; it shows the month while the range is that month's weeks", () => {
  const unset = render({});
  assert.doesNotMatch(unset, /aria-label="[^"]*: the weeks whose Sunday is in/); // no month buttons
  assert.match(unset, /<label class="sr-only" for="month-w1">Month for Labor vs target/);
  assert.deepEqual(options(unset, "month-w1"), ["custom", "2030-09", "2030-10", "2030-11"]);
  assert.match(unset, /<option value="2030-09">Sep 2030<\/option>/);
  assert.match(unset, /<option value="custom"[^>]*>Custom<\/option>/);
  // The fixture's default range happens to be Oct's weeks, so Oct shows.
  assert.equal(selected(unset, "month-w1"), "2030-10");
  assert.equal(selected(render({}, { weeks: WEEKS, defaultRange: { from: "2030-10-13", to: "2030-11-03" } }), "month-w1"), "custom");
  // Oct 2030's weeks: Oct 6 to Oct 27.
  const oct = render({ from: "2030-10-06", to: "2030-10-27" });
  assert.equal(selected(oct, "month-w1"), "2030-10");
  assert.match(oct, /weeks of Oct 6 to Oct 27/);
  // Sep 2030's weeks run to Sep 29; Nov's are cut to the one on file.
  assert.equal(selected(render({ from: "2030-09-01", to: "2030-09-29" }), "month-w1"), "2030-09");
  assert.equal(selected(render({ from: "2030-11-03", to: "2030-11-24" }), "month-w1"), "2030-11");
  assert.equal(selected(render({ from: "2030-09-29", to: "2030-10-27" }), "month-w1"), "custom");
});

test("a view saved under the old month picker shows that month's weeks", () => {
  // Views are cleaned as they load (cleanWidgets): Sep 2030 is Sep 1 to Sep 29.
  const html = render({ month: "2030-09" });
  assert.match(html, /weeks of Sep 1 to Sep 29/);
  assert.equal(selected(html, "from-w1"), "2030-09-01");
  assert.equal(selected(html, "to-w1"), "2030-09-29");
});

test("when its reads fail the card says it could not load, with no picker", () => {
  const html = render({}, null);
  assert.match(text(html), /Could not load hourly payroll, daily sales, catering bookings, concession events or the control board\./);
  assert.doesNotMatch(html, /id="from-w1"/);
});

test("the card holds all labor, salaried and hourly, to the total payroll target, never the hourly goal (Alina, 2026-11-18)", () => {
  const t = text(render({}));
  assert.match(t, /The same test the Targets tab sets: everything the store pays its people, with employer taxes and workers. comp, as a\s+share of everything it sells, against the payroll target/);
  assert.match(t, /All labor = hourly \+ salaried\./);
  assert.match(t, /Salaried = the Targets tab.s fixed\s+payroll/);
  assert.match(t, /Target % = the Targets tab.s total payroll target in force on each day \(25\.0% in these weeks\)/);
  assert.match(t, /Variance hours = variance \$ at the\s+week.s own hourly cost per hour/);
  assert.doesNotMatch(t, /all-in hourly goal/);
  assert.doesNotMatch(t, /catering crew billed to clients/);
});

test("the card says sales are in-store, delivery and catering, and that catering crews count (Alina, 2026-11-18)", () => {
  const t = text(render({}));
  assert.match(t, /Sales = in-store \(register and online pickup\) \+ delivery .* \+ booked catering by\s+event date, before tax\. Delivery counts because the scoopers make those orders\./);
  assert.match(t, /catering crews included/);
  // Catering crews' labor counts, so the method takes off no catering and counts more than in-store sales.
  assert.doesNotMatch(t, /never counts in the labor %/);
  assert.doesNotMatch(t, /less all catering and marketing work/);
  assert.doesNotMatch(t, /in-store only/i);
  assert.doesNotMatch(t, /labor hours x staff count/);
});

test("a week the shop was closed for part of: its bar is the open days, a line under the chart names the days, and the closed-day salary shows in the table (Alina, 2026-12-09)", () => {
  const shut = wk("2030-10-06", "2030-10-12", {
    salaried: 250, actual: 1_300, actualPct: 1_300 / 4_800, varianceDollars: 100, closedSalary: 100,
    closedDays: [{ date: "2030-10-09", label: "Holiday" }, { date: "2030-10-10", label: "Holiday" }],
  });
  const weeks = [shut, ...WEEKS.filter((w) => w.start !== "2030-10-06")];
  const html = text(render({}, { weeks, defaultRange: DEFAULT }));
  assert.match(html, /Oct 6: shop closed Oct 9 to Oct 10 \(Holiday\)\. The bar is the days it was open; the \$100 of salary paid on the closed days counts in the totals above\./);
  assert.match(html, /figures above the chart add it back in/);
  const t = text(renderToStaticMarkup(React.createElement(LaborTargetTable, { weeks: [shut], range: DEFAULT })));
  assert.match(t, /Oct 6–12 \$4,800 \$3,900 \$600 \$300 \$1,300 \$1,050 \$250 \$100, Oct 9 to Oct 10 \(Holiday\) 27\.1%/);
  // A week with no closed day has no line and a blank cell.
  assert.doesNotMatch(text(render({})), /shop closed/);
});

test("closed days are named as the shop had them: one day alone, scattered days listed, and no salary figure when it is unknown", () => {
  const one = wk("2030-10-06", "2030-10-12", { closedSalary: 50, closedDays: [{ date: "2030-10-09", label: null }] });
  const scattered = wk("2030-10-13", "2030-10-19", {
    closedSalary: 100, closedDays: [{ date: "2030-10-14", label: "Repairs" }, { date: "2030-10-16", label: "Holiday" }],
  });
  const unknown = wk("2030-10-20", "2030-10-26", { salaried: null, closedSalary: null, closedDays: [{ date: "2030-10-22", label: "Snow" }] });
  const range: WeekRange = { from: "2030-10-06", to: "2030-10-20" };
  const t = text(render({ from: range.from, to: range.to }, { weeks: [one, scattered, unknown], defaultRange: range }));
  assert.match(t, /Oct 6: shop closed Oct 9\. The bar is the days it was open; the \$50 of salary/);
  assert.match(t, /Oct 13: shop closed Oct 14, Oct 16 \(Repairs, Holiday\)\. The bar/);
  assert.match(t, /Oct 20: shop closed Oct 22 \(Snow\)\. The bar is the days it was open\./);
  const cells = text(renderToStaticMarkup(React.createElement(LaborTargetTable, { weeks: [one, scattered, unknown], range })));
  assert.match(cells, /\$350 \$50, Oct 9 29\.2%/);
  assert.match(cells, /\$350 \$100, Oct 14, Oct 16 \(Repairs, Holiday\) 29\.2%/);
  assert.match(cells, /n\/a n\/a 29\.2%/); // salaried and the closed-day salary both unknown, never $0
});

test("training is listed under Show numbers, and the card says it has its own budget (the owner, 2026-12-10)", () => {
  const weeks = [wk("2030-10-06", "2030-10-12", { trainingHours: 8, trainingOffset: 160 })];
  const t = text(renderToStaticMarkup(React.createElement(LaborTargetTable, { weeks, range: { from: "2030-10-06", to: "2030-10-06" } })));
  assert.match(t, /\+10 h 8 h, \$160 all-in/);
  assert.match(text(render({})), /Training has its own budget too, so punches on Training shifts, the trainee.s and the trainer.s, are taken off/);
});

/** A show across a weekend: 10% labor over both weeks (7.5% and 15%), both still at expected sales. */
const SHOW = {
  weeks: [
    wk("2030-10-06", "2030-10-12", { concessionSales: 2_000, concessionEstimates: ["Test Expo"], concessionHours: 10, concessionCost: 150 }),
    wk("2030-10-13", "2030-10-19", { concessionSales: 1_000, concessionEstimates: ["Test Expo"], concessionHours: 5, concessionCost: 150 }),
  ],
  defaultRange: { from: "2030-10-06", to: "2030-10-13" },
};

test("the card reads concessions on their own: their crew over their sales, for the weeks shown", () => {
  assert.match(text(render({}, SHOW)), /Concessions on their own: 10\.0% labor, \$300 of hourly crew on \$3,000 of sales\. Not in the figures above\./);
  assert.match(text(render({ from: "2030-10-13", to: "2030-10-13" }, SHOW)), /15\.0% labor, \$150 of hourly crew on \$1,000 of sales/);
});

test("the card names an event still at expected sales once, however many weeks it falls in", () => {
  assert.match(text(render({}, SHOW)), /figures above\. Test Expo at expected sales: enter the actual on the Targets tab\./);
});

test("the card names no event as an estimate once the actuals are in", () => {
  const entered = { ...SHOW, weeks: SHOW.weeks.map((w) => ({ ...w, concessionEstimates: [] })) };
  assert.match(text(render({}, entered)), /Concessions on their own/);
  assert.doesNotMatch(text(render({}, entered)), /at expected sales/);
});

test("an estimate in a week with no crew set apart is not named: its sales are not in the concessions %", () => {
  const uncrewed = wk("2030-10-20", "2030-10-26", { concessionSales: 500, concessionEstimates: ["Test Fair"] });
  const t = text(render({}, { weeks: [...SHOW.weeks, uncrewed], defaultRange: { from: "2030-10-06", to: "2030-10-20" } }));
  assert.match(t, /on \$3,000 of sales\. Not in the figures above\. Test Expo at expected sales/);
  assert.doesNotMatch(t, /Test Fair/);
});

test("weeks with no concession event draw no concessions line", () => {
  assert.doesNotMatch(text(render({})), /Concessions on their own/);
});

test("Show numbers lists each week's concession sales, crew and labor %, marking sales still an estimate", () => {
  const rows = text(renderToStaticMarkup(React.createElement(LaborTargetTable, { weeks: SHOW.weeks, range: SHOW.defaultRange })));
  assert.match(rows, /\$2,000 \(estimate\) 10 h, \$150 all-in 7\.5% Oct 13.*\$1,000 \(estimate\) 5 h, \$150 all-in 15\.0%\s*$/);
});

test("the card says a salaried manager working an event stays in the store's labor", () => {
  assert.match(text(render({})), /A salaried manager working an event stays in the store.s salaried labor\./);
});

test("a show with no Concessions crew lists its sales with no crew and no %, and draws no line", () => {
  const show = { weeks: [wk("2030-10-06", "2030-10-12", { concessionSales: 1_000, concessionEstimates: [] })], defaultRange: { from: "2030-10-06", to: "2030-10-06" } };
  assert.doesNotMatch(text(render({}, show)), /Concessions on their own/);
  const rows = text(renderToStaticMarkup(React.createElement(LaborTargetTable, { weeks: show.weeks, range: show.defaultRange })));
  assert.match(rows, /\$1,000\s*$/);
});
