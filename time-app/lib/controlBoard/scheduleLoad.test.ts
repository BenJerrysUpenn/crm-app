// What the Schedule page reads for its labor line (bj-finance #695):
// loadScheduleLabor() drives the real supabase-js client against the
// stand-in Supabase project (testing/fakeSupabase.ts), as the signed-in
// manager. Invented figures only; crm-app is public.
//
//   npm test        (node --test; Node runs TypeScript directly)

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import type { SupabaseClient } from "@supabase/supabase-js";
import { loadAppModule, startFakeSupabase, type FakeSupabase } from "../testing/fakeSupabase.ts";

type LoadModule = typeof import("./scheduleLoad.ts");
const { loadScheduleLabor, loadCateringBookings } = await loadAppModule<LoadModule>("lib/controlBoard/scheduleLoad.ts");
const { NEEDS_MIGRATION } = await loadAppModule<typeof import("./load.ts")>("lib/controlBoard/load.ts");
const { createClient } = await loadAppModule<{ createClient: () => SupabaseClient }>("lib/supabase/server.ts");

const WEEK = "2030-10-13";
const TODAY = "2030-10-10";
const MANAGER = "00000000-0000-0000-0000-0000000000b1";
const NOTE = { review_by: "2031-12-31", source: "invented", method: null, recorded_by: MANAGER, recorded_at: "2030-01-01T00:00:00Z", effective_from: "2030-01-01" };

const ACTIVE: { id: string; full_name: string; hourly_rate: string; pay_type: "hourly"; active: boolean }[] = [
  { id: MANAGER, full_name: "Store Manager", hourly_rate: "10", pay_type: "hourly", active: true },
  { id: "p-twenty", full_name: "Twenty Hourly", hourly_rate: "20", pay_type: "hourly", active: true },
];

let db: FakeSupabase;

// The stand-in project answers every read with every column, whatever
// select() names; hosted PostgREST returns only the named ones. Reads of
// `table` get just the selected columns, so a column the loader forgets to
// select arrives missing here as it would in production.
function returnOnlySelectedColumnsOf(table: string) {
  const project = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const select = url.searchParams.get("select");
    const response = await project(request);
    if (request.method !== "GET" || url.pathname !== `/rest/v1/${table}` || !select || select === "*" || !response.ok) return response;
    const columns = select.split(",");
    const rows = (await response.json()) as Record<string, unknown>[];
    return Response.json(rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c]]))), { status: response.status });
  }) as typeof fetch;
}

// Hosted PostgREST returns at most 1,000 rows a request, whatever range was
// asked for; the stand-in project returns them all. Reads of `table` are cut
// to that cap, so a loader that does not page loses the rows past it here too.
function capRowsPerRequestOf(table: string, cap = 1000) {
  const project = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const response = await project(request);
    if (request.method !== "GET" || new URL(request.url).pathname !== `/rest/v1/${table}` || !response.ok) return response;
    const rows = (await response.json()) as unknown[];
    return Response.json(Array.isArray(rows) ? rows.slice(0, cap) : rows, { status: response.status });
  }) as typeof fetch;
}

/** Days before today (Oct 10) with sales on file, newest first from Oct 9: 1,000 in-store and `delivery`. */
function recent(n: number, delivery: string | null, from = "2030-10-09") {
  return Array.from({ length: n }, (_, k) => {
    const d = new Date(`${from}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - k);
    return { day: d.toISOString().slice(0, 10), in_store: "1000.00", delivery, basis: "booked", source: "square" };
  });
}
/** Replace the seeded recent days with `rows`. */
function setRecent(rows: ReturnType<typeof recent>) {
  db.tables.sales_daily_in_store = [...(db.tables.sales_daily_in_store as { day: string }[]).filter((r) => r.day < "2030-01-01"), ...rows];
}

const quote = (id: number) => ({ id, stage: "Sent Quote", payment_status: null, event_date: "2030-10-14", created_at: "2030-09-01", subtotal_pretax: "100", total_with_tax: null, amount_paid: null, company: "Invented Quote", source: "form", archived: 0, labor_hours: 1, staff_count: 1 });

beforeEach(() => {
  db = startFakeSupabase({
    profiles: [
      // is_overhead is NOT NULL DEFAULT false in the database (migration 45).
      { ...ACTIVE[0], role: "manager", is_overhead: false },
      { ...ACTIVE[1], role: "employee", is_overhead: false },
      { id: "p-gone", role: "employee", full_name: "Gone Hourly", hourly_rate: "12", pay_type: "hourly", active: false, is_overhead: false },
      { id: "p-gone-overhead", role: "employee", full_name: "Gone Overhead", hourly_rate: "30", pay_type: "hourly", active: false, is_overhead: true },
      { id: "p-overhead-salaried", role: "manager", full_name: "Overhead Salaried", hourly_rate: null, pay_type: "salaried", active: true, is_overhead: true },
    ],
    // Sales 800,000 + 200,000, payroll 25%, taxes and comp 25% of wages: a 20% hourly goal.
    control_settings: [
      { id: 1, key: "sales_estimate.in_store", value: "800000", detail: {}, ...NOTE },
      { id: 2, key: "sales_estimate.catering", value: "200000", detail: {}, ...NOTE },
      { id: 3, key: "target.payroll_pct", value: "0.25", detail: {}, ...NOTE },
      { id: 4, key: "tax.fica", value: "0.15", detail: { wage_cap: null }, ...NOTE },
      { id: 5, key: "tax.futa", value: "0.05", detail: { wage_cap: null }, ...NOTE },
      { id: 6, key: "tax.pa_uc", value: "0.04", detail: { wage_cap: null }, ...NOTE },
      { id: 7, key: "tax.workers_comp", value: "1", detail: {}, ...NOTE },
    ],
    profile_salaries: [
      { id: 1, profile_id: "p-overhead-salaried", annual_salary: "50000.00", ...NOTE },
    ],
    sales_monthly: [
      { month: "2030-09-01", source: "qbo", in_store: "11000.00" },
      { month: "2029-09-01", source: "seller", in_store: "10000.00" },
    ],
    // Sunday and Monday of the same week 52 weeks earlier: the previous owner's books, no delivery on file.
    // Then the 28 days before today (Sep 12 to Oct 9): delivery on file at 0, a delivery share of 0, so
    // projected sales are last year's in-store unless a test changes them.
    sales_daily_in_store: [
      { day: "2029-10-14", in_store: "1000.00", delivery: null, basis: "booked", source: "seller" },
      { day: "2029-10-15", in_store: "1000.00", delivery: null, basis: "booked", source: "seller" },
      { day: "2029-10-22", in_store: "9999.00", delivery: null, basis: "booked", source: "seller" },
      ...recent(28, "0.00"),
    ],
    deals: [
      // Booked: 2 crew billed 4h each = 8 crew hours. The labor line never reads it; the Labor Hours Planning card's bookings do.
      { id: 1, stage: "Booked Paid", payment_status: "Paid", event_date: "2030-10-14", created_at: "2030-09-01", subtotal_pretax: "400", total_with_tax: "432", amount_paid: "432", company: "Invented Co", source: "form", archived: 0, labor_hours: 4, staff_count: 2 },
      { id: 2, stage: "Sent Quote", payment_status: null, event_date: "2030-10-14", created_at: "2030-09-01", subtotal_pretax: "999", total_with_tax: null, amount_paid: null, company: "Not Booked", source: "form", archived: 0, labor_hours: 5, staff_count: 3 },
    ],
    deal_events: [],
  });
  db.signIn(MANAGER);
  returnOnlySelectedColumnsOf("profiles");
  returnOnlySelectedColumnsOf("deals");
});

const at = (day: string, hh: number) => new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), hh + 4)).toISOString();

test("a manager's week: last year's same weekdays, the board's goal, and an inactive person's shift at their rate; a booked deal adds nothing", async () => {
  const load = await loadScheduleLabor(createClient(), {
    weekStart: WEEK,
    today: TODAY,
    shifts: [{ id: 1, employee_id: "p-gone", starts_at: at("2030-10-14", 12), ends_at: at("2030-10-14", 17), position: "Scooper" }],
    employees: ACTIVE,
    shiftTypes: [{ name: "Scooper", in_store: true }],
  });
  assert.ok(load.ready);
  const { labor } = load;
  assert.deepEqual(load.problems, []);
  assert.equal(labor.boardEmpty, false);
  assert.equal(labor.days[0].lastYearInStore.value, 1_000);
  assert.ok(Math.abs((labor.days[1].projectedSales.value ?? 0) - 1_100) < 1e-6, "in-store and delivery (none lately): the deal's $ is not in it");
  assert.ok(Math.abs((labor.days[1].targetHours.value ?? 0) - 220 / 15) < 1e-6, "1,100 x 20% / an average of 15; the booked deal's 8 billed crew hours are not added");
  assert.equal(labor.days[2].targetHours.value, null, "no last-year Tuesday on file");
  assert.equal(labor.labor.wages, 60, "5h at the inactive person's 12");
});

test("before migration 43 the line says so", async () => {
  db.missingTables.push("control_settings", "profile_salaries");
  const load = await loadScheduleLabor(createClient(), { weekStart: WEEK, today: TODAY, shifts: [], employees: ACTIVE, shiftTypes: [] });
  assert.deepEqual(load, { ready: false, reason: NEEDS_MIGRATION });
});

test("with no deal on the week's shifts the line reads no deals at all, so a deals outage cannot touch it", async () => {
  db.missingTables.push("deals", "deal_events");
  const load = await loadScheduleLabor(createClient(), { weekStart: WEEK, today: TODAY, shifts: [], employees: ACTIVE, shiftTypes: [] });
  assert.ok(load.ready);
  assert.deepEqual(load.problems, []);
  assert.ok(Math.abs((load.labor.days[0].targetHours.value ?? 0) - 220 / 15) < 1e-6);
});

test("when the deals on the week's shifts cannot be read the line still draws, says so, and those shifts count by their position", async () => {
  db.missingTables.push("deals");
  const load = await loadScheduleLabor(createClient(), {
    weekStart: WEEK,
    today: TODAY,
    shifts: [
      { id: 1, employee_id: "p-twenty", starts_at: at("2030-10-14", 10), ends_at: at("2030-10-14", 14), position: "Scooper", deal_id: 1 },
      { id: 2, employee_id: "p-twenty", starts_at: at("2030-10-14", 15), ends_at: at("2030-10-14", 18), position: "Catering", deal_id: 1 },
    ],
    employees: ACTIVE,
    shiftTypes: [{ name: "Scooper", in_store: true }, { name: "Catering", in_store: false }],
  });
  assert.ok(load.ready);
  assert.equal(load.problems.length, 1);
  assert.match(load.problems[0], /^Marketing deals could not be read, so shifts on a deal count by their position alone: /);
  assert.equal(load.labor.hourlyHours, 4, "the Scooper shift stays in; the Catering one is out by its position");
  assert.ok(Math.abs((load.labor.days[1].targetHours.value ?? 0) - 220 / 15) < 1e-6, "the target never waits on a deal");
});

test("a week still ahead takes its trend from the last full month before today", async () => {
  const load = await loadScheduleLabor(createClient(), { weekStart: "2030-11-03", today: TODAY, shifts: [], employees: ACTIVE, shiftTypes: [] });
  assert.ok(load.ready);
  assert.equal(load.labor.trend.lastMonth.month, "2030-09-01");
  assert.ok(Math.abs((load.labor.trend.factor.value ?? 0) - 1.1) < 1e-9);
});

test("when last year's daily sales cannot be read the line says so and every day's target is missing, not zero", async () => {
  db.missingTables.push("sales_daily_in_store");
  const load = await loadScheduleLabor(createClient(), { weekStart: WEEK, today: TODAY, shifts: [], employees: ACTIVE, shiftTypes: [] });
  assert.ok(load.ready);
  assert.ok(load.problems.some((p) => p.startsWith("Last year's daily sales could not be read: ")), load.problems.join(" | "));
  assert.ok(load.problems.some((p) => p.startsWith("Recent daily sales could not be read, so last year's delivery is not known: ")), load.problems.join(" | "));
  assert.equal(load.labor.days[0].lastYearInStore.value, null);
  assert.equal(load.labor.days[0].targetHours.value, null);
});

// ---- Delivery (Alina, 2026-11-18): last year's delivery is in projected sales ----

test("a last-year day with delivery on file adds it, read from the last-year query's delivery column", async () => {
  returnOnlySelectedColumnsOf("sales_daily_in_store");
  (db.tables.sales_daily_in_store as Record<string, unknown>[]).find((r) => r.day === "2029-10-15")!.delivery = "200.00";
  const load = await loadScheduleLabor(createClient(), { weekStart: WEEK, today: TODAY, shifts: [], employees: ACTIVE, shiftTypes: [] });
  assert.ok(load.ready);
  assert.deepEqual(load.problems, []);
  assert.equal(load.labor.days[1].lastYearDelivery.value, 200);
  assert.ok(Math.abs((load.labor.days[1].projectedSales.value ?? 0) - 1_320) < 1e-6, "(1,000 + 200) x 1.1");
  // Sunday has none on file: in-store x the recent share, 0 here.
  assert.equal(load.labor.days[0].lastYearDelivery.value, 0);
});

test("a last-year day with no delivery on file uses the share over the 28 days before today", async () => {
  returnOnlySelectedColumnsOf("sales_daily_in_store");
  // 100 of delivery on 1,000 in-store each of the 28 days: 10%. Today, and the day before the 28, are not read.
  setRecent([...recent(28, "100.00"), { ...recent(1, "9000.00", "2030-10-10")[0] }, { ...recent(1, "9000.00", "2030-09-11")[0] }]);
  const load = await loadScheduleLabor(createClient(), { weekStart: WEEK, today: TODAY, shifts: [], employees: ACTIVE, shiftTypes: [] });
  assert.ok(load.ready);
  assert.deepEqual(load.problems, []);
  assert.ok(Math.abs((load.labor.days[0].lastYearDelivery.value ?? 0) - 100) < 1e-6);
  assert.ok(Math.abs((load.labor.days[0].projectedSales.value ?? 0) - 1_210) < 1e-6, "(1,000 + 1,000 x 10%) x 1.1");
  assert.ok(Math.abs((load.labor.days[0].targetHours.value ?? 0) - 242 / 15) < 1e-6);
});

test("for a past week the share is the 28 days before the week, not before today", async () => {
  // The week of Sep 29 is over by Oct 10: its share ends Sep 28. Sep 1-28 at 20%; Sep 29-Oct 9 at 90%, not read.
  setRecent([...recent(28, "200.00", "2030-09-28"), ...recent(11, "900.00")]);
  db.tables.sales_daily_in_store.push({ day: "2029-09-30", in_store: "1000.00", delivery: null, basis: "booked", source: "seller" });
  const load = await loadScheduleLabor(createClient(), { weekStart: "2030-09-29", today: TODAY, shifts: [], employees: ACTIVE, shiftTypes: [] });
  assert.ok(load.ready);
  assert.ok(Math.abs((load.labor.days[0].lastYearDelivery.value ?? 0) - 200) < 1e-6, "1,000 x 20%");
});

test("with delivery on file for under 14 of the recent days, a day without its own delivery has no target and says so", async () => {
  // All 28 days on file, but only 13 with delivery: the other 15 are from before migration 61.
  setRecent(recent(28, null).map((r, k) => (k < 13 ? { ...r, delivery: "100.00" } : r)));
  const load = await loadScheduleLabor(createClient(), { weekStart: WEEK, today: TODAY, shifts: [], employees: ACTIVE, shiftTypes: [] });
  assert.ok(load.ready);
  assert.deepEqual(load.problems, [], "a short history is not a read failure");
  assert.equal(load.labor.days[0].targetHours.value, null);
  assert.equal(load.labor.days[0].short, "no delivery share");
  assert.ok(load.labor.target.hours.needs.includes("delivery sales on file for at least 14 of the last 84 days"), load.labor.target.hours.needs.join(" | "));
});

test("with this month's delivery not on file yet, the target estimates delivery from the latest four weeks on file and says so", async () => {
  returnOnlySelectedColumnsOf("sales_daily_in_store");
  // The 28 days before today have none; the 28 before them are at 10%.
  setRecent([...recent(28, null), ...recent(28, "100.00", "2030-09-11")]);
  const load = await loadScheduleLabor(createClient(), { weekStart: WEEK, today: TODAY, shifts: [], employees: ACTIVE, shiftTypes: [] });
  assert.ok(load.ready);
  assert.ok(Math.abs((load.labor.days[0].projectedSales.value ?? 0) - 1_210) < 1e-6, "(1,000 + 1,000 x 10%) x 1.1");
  assert.deepEqual(load.problems, ["Recent delivery sales are not on file yet, so the target estimates delivery from Thu, Aug 15, 2030 to Wed, Sep 11, 2030."]);
});

test("the older delivery days are not mentioned in a week that estimates no delivery from them", async () => {
  setRecent([...recent(28, null), ...recent(28, "100.00", "2030-09-11")]);
  const problems = async () => {
    const load = await loadScheduleLabor(createClient(), { weekStart: WEEK, today: TODAY, shifts: [], employees: ACTIVE, shiftTypes: [] });
    assert.ok(load.ready);
    return load.problems;
  };
  const lastYear = (db.tables.sales_daily_in_store as Record<string, unknown>[]).filter((r) => String(r.day) < "2030-01-01");
  // Sunday and Monday are the only days with last-year sales. Monday has its own delivery on file; Sunday is closed.
  lastYear.find((r) => r.day === "2029-10-15")!.delivery = "200.00";
  assert.equal((await problems()).length, 1, "Sunday, still open, is estimated");
  db.tables.store_hours_exceptions = [{ date: "2030-10-13", label: "Invented holiday", is_closed: true, opens: null, closes: null }];
  assert.deepEqual(await problems(), []);
});

test("when only the recent daily sales cannot be read the line says so, and a day without its own delivery has no target", async () => {
  // Refuse the second read of the table: the 84 days before today.
  const project = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.pathname === "/rest/v1/sales_daily_in_store" && url.searchParams.getAll("day").includes("gte.2030-07-18")) {
      return Response.json({ code: "42501", details: null, hint: null, message: "permission denied" }, { status: 403 });
    }
    return project(request);
  }) as typeof fetch;
  (db.tables.sales_daily_in_store as Record<string, unknown>[]).find((r) => r.day === "2029-10-15")!.delivery = "200.00";
  const load = await loadScheduleLabor(createClient(), { weekStart: WEEK, today: TODAY, shifts: [], employees: ACTIVE, shiftTypes: [] });
  assert.ok(load.ready);
  assert.deepEqual(load.problems, ["Recent daily sales could not be read, so last year's delivery is not known: permission denied"]);
  assert.equal(load.labor.days[0].targetHours.value, null);
  assert.ok(Math.abs((load.labor.days[1].projectedSales.value ?? 0) - 1_320) < 1e-6, "Monday has its own delivery on file");
});

test("a booked deal missing its billed crew hours never makes the line missing: the line reads no quote", async () => {
  db.tables.deals.push({ id: 3, stage: "Booked Paid", payment_status: "Paid", event_date: "2030-10-14", created_at: "2030-09-01", subtotal_pretax: "300", total_with_tax: null, amount_paid: "100", company: "No Hours Co", source: "form", archived: 0, labor_hours: null, staff_count: null });
  const load = await loadScheduleLabor(createClient(), {
    weekStart: WEEK,
    today: TODAY,
    shifts: [{ id: 1, employee_id: "p-twenty", starts_at: at("2030-10-14", 10), ends_at: at("2030-10-14", 14), position: "Catering", deal_id: 3 }],
    employees: ACTIVE,
    shiftTypes: [{ name: "Catering", in_store: false }],
  });
  assert.ok(load.ready);
  assert.deepEqual(load.problems, []);
  assert.ok(Math.abs((load.labor.days[1].targetHours.value ?? 0) - 220 / 15) < 1e-6);
  assert.equal(load.labor.hourlyHours, 0, "its Catering shift is catering work, out of the line");
  assert.equal(load.labor.labor.total, 0);
});

test("a shift on a marketing deal is marketing work whatever its position: event type starting Marketing, or stage Closed Marketing Event", async () => {
  db.tables.control_settings.push({ id: 9, key: "rule.catering_premium", value: "2", detail: { cap_rate: 21 }, ...NOTE });
  db.tables.deals.push(
    { id: 5, stage: "Event Complete", payment_status: null, event_type: "Marketing Event", event_date: "2030-10-14", created_at: "2030-09-01", subtotal_pretax: "0", total_with_tax: null, amount_paid: null, company: "Invented Expo", source: "manual", archived: 0, labor_hours: 0, staff_count: 2 },
    { id: 6, stage: "Closed Marketing Event", payment_status: null, event_type: "Birthday Party", event_date: "2030-10-15", created_at: "2030-09-01", subtotal_pretax: "0", total_with_tax: null, amount_paid: null, company: "Invented Tabling", source: "manual", archived: 0, labor_hours: 5, staff_count: 1 },
  );
  const load = await loadScheduleLabor(createClient(), {
    weekStart: WEEK,
    today: TODAY,
    shifts: [
      { id: 1, employee_id: "p-twenty", starts_at: at("2030-10-14", 10), ends_at: at("2030-10-14", 14), position: "Catering", deal_id: 5 },
      { id: 2, employee_id: MANAGER, starts_at: at("2030-10-15", 10), ends_at: at("2030-10-15", 13), position: "Scooper", deal_id: 6 },
      { id: 3, employee_id: MANAGER, starts_at: at("2030-10-16", 12), ends_at: at("2030-10-16", 18), position: "Scooper", deal_id: 1 },
    ],
    employees: ACTIVE,
    shiftTypes: [{ name: "Scooper", in_store: true }, { name: "Catering", in_store: false }],
  });
  assert.ok(load.ready);
  assert.deepEqual(load.problems, []);
  assert.equal(load.labor.hourlyHours, 6, "only the Scooper shift on the catering deal stays: 6h at 10; the 4h on the Marketing Event deal and the 3h on the Closed Marketing Event deal are out");
  assert.equal(load.labor.labor.total, 60);
});

test("a marketing deal past the first 200 deals on the week's shifts is still read as marketing", async () => {
  // 200 quotes crewed by a Scooper shift each fill the first read; the marketing deal is the 201st.
  for (let id = 1001; id <= 1200; id++) db.tables.deals.push(quote(id));
  db.tables.deals.push({ id: 1300, stage: "Closed Marketing Event", payment_status: null, event_type: "Marketing Event", event_date: "2030-10-15", created_at: "2030-09-01", subtotal_pretax: "0", total_with_tax: null, amount_paid: null, company: "Invented Expo", source: "manual", archived: 0, labor_hours: 0, staff_count: 1 });
  const shifts = Array.from({ length: 200 }, (_, k) => ({ id: k + 1, employee_id: "p-twenty", starts_at: at("2030-10-14", 10), ends_at: at("2030-10-14", 10), position: "Scooper", deal_id: 1001 + k }));
  shifts.push({ id: 300, employee_id: "p-twenty", starts_at: at("2030-10-15", 10), ends_at: at("2030-10-15", 14), position: "Scooper", deal_id: 1300 });
  const load = await loadScheduleLabor(createClient(), { weekStart: WEEK, today: TODAY, shifts, employees: ACTIVE, shiftTypes: [{ name: "Scooper", in_store: true }] });
  assert.ok(load.ready);
  assert.deepEqual(load.problems, []);
  assert.equal(load.labor.hourlyHours, 0, "the 201st deal's 4h Scooper shift is marketing work, out of the line");
});

test("a shift type marked not in-store does not close the night for the solo-close bonus", async () => {
  db.tables.control_settings.push({ id: 8, key: "rule.solo_close", value: "30", detail: { min_alone_hours: 4, out_at_or_after: "22:00" }, ...NOTE });
  const shifts = [
    { id: 1, employee_id: MANAGER, starts_at: at("2030-10-14", 12), ends_at: at("2030-10-14", 18), position: "Scooper" },
    { id: 2, employee_id: "p-twenty", starts_at: at("2030-10-14", 18), ends_at: at("2030-10-14", 23), position: "Delivery" },
  ];
  const asInStore = await loadScheduleLabor(createClient(), { weekStart: WEEK, today: TODAY, shifts, employees: ACTIVE, shiftTypes: [{ name: "Scooper", in_store: true }, { name: "Delivery", in_store: true }] });
  const notInStore = await loadScheduleLabor(createClient(), { weekStart: WEEK, today: TODAY, shifts, employees: ACTIVE, shiftTypes: [{ name: "Scooper", in_store: true }, { name: "Delivery", in_store: false }] });
  assert.ok(asInStore.ready && notInStore.ready);
  assert.equal(asInStore.labor.labor.solo, 30, "alone 18:00-23:00, out at 23:00");
  assert.equal(notInStore.labor.labor.solo, 0, "the in-store closer is out at 18:00");
});

test("overhead staff: an overhead salary stays out of the goal, and an overhead person's shift and rate stay out of hourly labor", async () => {
  const load = await loadScheduleLabor(createClient(), {
    weekStart: WEEK,
    today: TODAY,
    shifts: [
      { id: 1, employee_id: "p-gone-overhead", starts_at: at("2030-10-14", 12), ends_at: at("2030-10-14", 17), position: "Scooper" },
      { id: 2, employee_id: "p-overhead-salaried", starts_at: at("2030-10-14", 9), ends_at: at("2030-10-14", 12), position: "Scooper" },
    ],
    employees: [...ACTIVE, { id: "p-active-overhead", full_name: "Active Overhead", hourly_rate: "40", pay_type: "hourly", active: true, is_overhead: true }],
    shiftTypes: [{ name: "Scooper", in_store: true }],
  });
  assert.ok(load.ready);
  const { labor } = load;
  assert.ok(Math.abs((labor.days[0].hourlyGoal.value ?? 0) - 0.2) < 1e-9, "the overhead salary is not fixed payroll: the goal stays 20%");
  assert.equal(labor.avgRate.value, 15, "the active overhead person's rate is not in the average");
  assert.equal(labor.totalHours, 8, "both overhead shifts count in total hours");
  assert.equal(labor.hourlyHours, 0);
  assert.equal(labor.labor.wages, 0, "the inactive overhead person's shift is read as overhead too");
  assert.ok(!labor.labor.notCounted.some((n) => /Overhead/.test(n)), "overhead people are not listed as gaps");
});

// loadCateringBookings serves the Labor Hours Planning card's booked band.

test("the Labor Hours Planning bookings: a deal whose booking history cannot be read makes them missing, not guessed", async () => {
  db.missingTables.push("deal_events");
  const bookings = await loadCateringBookings(createClient(), WEEK, "2030-10-19", TODAY);
  assert.equal(bookings.catering, null);
  assert.match(bookings.problems[0], /^Catering bookings could not be read: /);
});

test("the Labor Hours Planning bookings: a booked deal past the first 1,000 deals of the week is still read", async () => {
  capRowsPerRequestOf("deals");
  for (let id = 1001; id <= 2000; id++) db.tables.deals.push(quote(id));
  // Ordered by id it is the 1,003rd deal: 3h x 2 crew on the Tuesday.
  db.tables.deals.push({ id: 3000, stage: "Booked Paid", payment_status: "Paid", event_date: "2030-10-15", created_at: "2030-09-01", subtotal_pretax: "300", total_with_tax: null, amount_paid: "300", company: "Late Row Co", source: "form", archived: 0, labor_hours: 3, staff_count: 2 });
  const bookings = await loadCateringBookings(createClient(), WEEK, "2030-10-19", TODAY);
  assert.deepEqual(bookings.problems, []);
  assert.deepEqual(bookings.catering, [
    { id: 1, day: "2030-10-14", billedHours: 8 },
    { id: 3000, day: "2030-10-15", billedHours: 6 },
  ], "Monday's booked deal on the first page, Tuesday's on the second");
});

test("the Labor Hours Planning bookings: a future deal booked only by its stage history counts however many deals the week has", async () => {
  // 252 deals in the week; the 252nd is marked Event Complete ahead of its day, and only its history shows it was booked.
  for (let id = 1001; id <= 1250; id++) db.tables.deals.push(quote(id));
  db.tables.deals.push({ id: 1300, stage: "Event Complete", payment_status: null, event_date: "2030-10-15", created_at: "2030-09-01", subtotal_pretax: "300", total_with_tax: null, amount_paid: null, company: "History Co", source: "form", archived: 0, labor_hours: 2, staff_count: 3 });
  db.tables.deal_events.push({ id: 1, deal_id: 1300, field: "stage", new_value: "Booked Paid", at: "2030-09-02T12:00:00Z" });
  const bookings = await loadCateringBookings(createClient(), WEEK, "2030-10-19", TODAY);
  assert.deepEqual(bookings.problems, []);
  assert.deepEqual(bookings.catering?.find((b) => b.id === 1300), { id: 1300, day: "2030-10-15", billedHours: 6 }, "2h x 3 crew, booked by its history");
});

test("the week's closed days, from the Targets tab, a Business closed note or the weekly pattern, have no in-store target", async () => {
  db.tables.store_hours = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, is_closed: weekday === 6, opens: weekday === 6 ? null : "12:00", closes: weekday === 6 ? null : "22:00" }));
  db.tables.store_hours_exceptions = [{ date: "2030-10-13", label: "Invented holiday", is_closed: true, opens: null, closes: null }];
  db.tables.annotations = [
    { id: 1, title: "Closed", start_date: "2030-10-14", end_date: "2030-10-14", business_closed: true },
    { id: 2, title: "Just a note", start_date: "2030-10-15", end_date: "2030-10-15", business_closed: false },
  ];
  const load = await loadScheduleLabor(createClient(), { weekStart: WEEK, today: TODAY, shifts: [], employees: ACTIVE, shiftTypes: [] });
  assert.ok(load.ready);
  assert.deepEqual(load.problems, []);
  assert.deepEqual(load.labor.days.map((d) => d.closed), [true, true, false, false, false, false, true]);
  assert.equal(load.labor.days[0].targetHours.value, 0, "closed by the Targets tab, though last year's Sunday sold 1,000");
  assert.equal(load.labor.days[1].targetHours.value, 0, "closed by a note: the booked deal adds nothing");
});

test("a Business closed note that began before the week closes the week's days it still covers", async () => {
  db.tables.annotations = [{ id: 1, title: "Invented long weekend", start_date: "2030-10-10", end_date: "2030-10-13", business_closed: true }];
  const load = await loadScheduleLabor(createClient(), { weekStart: WEEK, today: TODAY, shifts: [], employees: ACTIVE, shiftTypes: [] });
  assert.ok(load.ready);
  assert.deepEqual(load.labor.days.map((d) => d.closed), [true, false, false, false, false, false, false]);
});

test("a season closes the weekdays it closes from the day it takes effect, over the normal weekly pattern", async () => {
  db.tables.store_hours = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, is_closed: false, opens: "12:00", closes: "22:00" }));
  db.tables.store_hours_seasons = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
    effective_from: "2030-10-14", weekday, name: "Invented winter", is_closed: weekday === 0 || weekday === 3, opens: "12:00:00", closes: "20:00:00",
  }));
  const load = await loadScheduleLabor(createClient(), { weekStart: WEEK, today: TODAY, shifts: [], employees: ACTIVE, shiftTypes: [] });
  assert.ok(load.ready);
  assert.deepEqual(load.problems, []);
  assert.deepEqual(load.labor.days.map((d) => d.closed), [false, false, false, true, false, false, false], "Sunday 10-13 is before the season; Wednesday 10-16 is in it");
});

for (const table of ["store_hours", "store_hours_exceptions", "annotations"]) {
  test(`when closed days cannot be read (${table}) the line says so and projects every day as open`, async () => {
    db.tables.store_hours = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, is_closed: true, opens: null, closes: null }));
    db.missingTables.push(table);
    const load = await loadScheduleLabor(createClient(), { weekStart: WEEK, today: TODAY, shifts: [], employees: ACTIVE, shiftTypes: [] });
    assert.ok(load.ready);
    assert.ok(load.problems.some((p) => p.startsWith("Closed days could not be read")), load.problems.join(" | "));
    assert.ok(load.labor.days.every((d) => !d.closed));
  });
}

// ---------------------------------------------------------------------------
// The training budget (the owner, 2026-12-10)
// ---------------------------------------------------------------------------

test("the month's Training shifts are read past the week shown, a person no longer active included, against the budget", async () => {
  (db.tables.control_settings as object[]).push({ id: 8, key: "budget.training", value: "300", detail: {}, ...NOTE });
  const training = (id: number, employee_id: string, day: string, position = "Training") => ({ id, employee_id, starts_at: at(day, 12), ends_at: at(day, 16), position });
  db.tables.shifts = [
    training(1, "p-twenty", "2030-10-01"), // 4h x 20, another week of October
    training(2, "p-gone", "2030-10-31"), // 4h x 12
    training(3, "p-twenty", "2030-09-30"), // September
    training(4, "p-twenty", "2030-11-01"), // November
    training(5, "p-twenty", "2030-10-15", "Scooper"),
  ];
  const load = await loadScheduleLabor(createClient(), { weekStart: WEEK, today: TODAY, shifts: [], employees: ACTIVE, shiftTypes: [] });
  assert.ok(load.ready);
  assert.deepEqual(load.problems, []);
  assert.deepEqual(load.training, { month: "2030-10", hours: 8, dollars: 128, budget: 300, notCounted: [], offBudget: [] });
});

test("a salaried manager's Training shifts are named with their hours and draw nothing on the budget", async () => {
  (db.tables.control_settings as object[]).push({ id: 8, key: "budget.training", value: "300", detail: {}, ...NOTE });
  const training = (id: number, day: string, to: number) => ({ id, employee_id: "p-overhead-salaried", starts_at: at(day, 12), ends_at: at(day, to), position: "Training" });
  db.tables.shifts = [training(1, "2030-10-14", 17), training(2, "2030-10-15", 16)]; // 5h and 4h
  const load = await loadScheduleLabor(createClient(), { weekStart: WEEK, today: TODAY, shifts: [], employees: ACTIVE, shiftTypes: [] });
  assert.ok(load.ready);
  assert.deepEqual(load.training, { month: "2030-10", hours: 0, dollars: 0, budget: 300, notCounted: [], offBudget: ["Overhead Salaried (salaried, 9.0h)"] });
});

test("a Training type kept under another spelling still counts against the budget; a longer name does not", async () => {
  const at4 = (id: number, position: string) => ({ id, employee_id: "p-twenty", starts_at: at("2030-10-15", 12), ends_at: at("2030-10-15", 16), position });
  db.tables.shifts = [at4(1, "training"), at4(2, "Training "), at4(3, "Training room")];
  const load = await loadScheduleLabor(createClient(), { weekStart: WEEK, today: TODAY, shifts: [], employees: ACTIVE, shiftTypes: [] });
  assert.ok(load.ready);
  assert.equal(load.training?.hours, 8);
});

test("when the Training shifts cannot be read the page says so and shows no training figure", async () => {
  db.missingTables.push("shifts");
  const load = await loadScheduleLabor(createClient(), { weekStart: WEEK, today: TODAY, shifts: [], employees: ACTIVE, shiftTypes: [] });
  assert.ok(load.ready);
  assert.equal(load.training, null);
  assert.match(load.problems.join("; "), /Training shifts could not be read, so the training budget is not shown/);
});

test("a week across two months shows the training of the month most of it falls in, to that month's last evening in New York", async () => {
  db.tables.shifts = [
    { id: 1, employee_id: "p-twenty", starts_at: at("2030-09-30", 12), ends_at: at("2030-09-30", 17), position: "Training" }, // 5h, September
    { id: 2, employee_id: "p-twenty", starts_at: at("2030-10-31", 21), ends_at: at("2030-10-31", 23), position: "Training" }, // 2h, already November in UTC
    { id: 3, employee_id: "p-twenty", starts_at: at("2030-11-01", 12), ends_at: at("2030-11-01", 15), position: "Training" }, // 3h, November
  ];
  const shown = async (weekStart: string) => {
    const load = await loadScheduleLabor(createClient(), { weekStart, today: TODAY, shifts: [], employees: ACTIVE, shiftTypes: [] });
    assert.ok(load.ready);
    return [load.training?.month, load.training?.hours];
  };
  assert.deepEqual(await shown("2030-09-29"), ["2030-10", 2]); // 2 days of September, 5 of October
  assert.deepEqual(await shown("2030-10-27"), ["2030-10", 2]); // 5 days of October, 2 of November
  assert.deepEqual(await shown("2030-10-28"), ["2030-10", 2]); // a Monday week: 4 days of October, 3 of November
});
