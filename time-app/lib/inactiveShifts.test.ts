// Deactivating someone must deal with their future shifts, and no reader may
// hide or act on a shift that is assigned to someone off the schedule
// (crm-app #331 / withers-ventures-home #331).
//
//   1. Every way of setting active = false (the Team page's On schedule box,
//      Archive, and the offboarding step) turns their upcoming shifts into open
//      shifts and says so; past shifts and other people's shifts are left alone.
//   2. The schedule grid always has a row for an inactive person who holds a
//      shift that week, flagged inactive.
//   3. Reminders and the coverage check skip such a shift (treat it as open).
//
// Stand-in Supabase: lib/testing/fakeSupabase.ts.
//
//   npm test        (node --test; Node runs TypeScript directly)

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { cloneElement, createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { loadAppModule, startFakeSupabase, type FakeSupabase } from "./testing/fakeSupabase.ts";
import {
  inactiveOwnersOfShifts,
  openIfInactive,
  releaseFailedNotice,
  releasedNotice,
} from "./inactiveShifts.ts";
import { DB_NOW } from "./testing/fakeSupabase.ts";
import type { LifecycleWithSteps, Profile } from "./types.ts";

type Handler = (request: Request, ctx: { params: { id: string } }) => Promise<Response>;
const profiles = await loadAppModule<{ PATCH: Handler }>("app/api/profiles/[id]/route.ts");
const cron = await loadAppModule<{ GET: (request: Request) => Promise<Response> }>("app/api/cron/missed-clockins/route.ts");
const checkWeek = await loadAppModule<{ GET: (request: Request) => Promise<Response> }>("app/api/schedule/check-week/route.ts");
const execute = await loadAppModule<typeof import("./staffing/execute.ts")>("lib/staffing/execute.ts");
const { default: SchedulePage } = await loadAppModule<{
  default: (props: { searchParams: { week?: string } }) => Promise<ReactElement>;
}>("app/schedule/page.tsx");
const { default: ScheduleBoard } = await loadAppModule<{ default: (props: never) => ReactElement }>("components/ScheduleBoard.tsx");
const { AppRouterContext } = createRequire(import.meta.url)(
  "next/dist/shared/lib/app-router-context.shared-runtime.js",
) as { AppRouterContext: import("react").Context<unknown> };

const MANAGER = "00000000-0000-0000-0000-00000000000a";
const SAM = "00000000-0000-0000-0000-00000000000b"; // the person who gets deactivated
const JO = "00000000-0000-0000-0000-00000000000c";

// A New York wall-clock time in December (Eastern Standard Time, UTC-5).
function nyTime(date: string, hhmm: string) {
  return new Date(`${date}T${hhmm}:00-05:00`).toISOString();
}
function patch(id: string, body: unknown): Promise<Response> {
  return profiles.PATCH(
    new Request(`http://time.test/api/profiles/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
    { params: { id } },
  );
}

let nextId = 1;
function shift(employee_id: string | null, date: string, from: string, to: string, extra: Record<string, unknown> = {}) {
  return {
    id: nextId++,
    employee_id,
    location_id: 1,
    starts_at: nyTime(date, from),
    ends_at: nyTime(date, to),
    position: "PENN Opener",
    notes: null,
    published: true,
    acknowledged_at: null,
    deal_id: null,
    ...extra,
  };
}

let db: FakeSupabase;
const owner = (shiftId: number) => db.rows("shifts").find((s) => s.id === shiftId)!.employee_id;

// "Now" is Tuesday 2026-12-01, 10:00 New York.
const NOW = Date.parse(nyTime("2026-12-01", "10:00"));

beforeEach(() => {
  nextId = 1;
  mock.timers.enable({ apis: ["Date"], now: NOW });
});
afterEach(() => mock.timers.reset());

function seed(shifts: Record<string, unknown>[], extra: Record<string, unknown[]> = {}) {
  db = startFakeSupabase({
    profiles: [
      { id: MANAGER, role: "manager", active: true, archived_at: null, full_name: "Test Manager", phone: null },
      { id: SAM, role: "employee", active: true, archived_at: null, full_name: "Sam Lee", phone: "+12155550101" },
      { id: JO, role: "employee", active: true, archived_at: null, full_name: "Jo Park", phone: "+12155550102" },
    ],
    shifts,
    shift_requests: [],
    shift_types: [{ name: "PENN Opener", in_store: true }],
    annotations: [],
    availability: [],
    notifications: [],
    time_entries: [],
    shift_notices: [],
    shift_digests: [],
    availability_notices: [],
    availability_digests: [],
    locations: [{ id: 1, name: "Store", is_default: true }],
    ...extra,
  });
  db.signIn(MANAGER);
}

// ---- 1. deactivating opens the future shifts --------------------------------

const PAST = () => shift(SAM, "2026-11-25", "12:00", "17:00");
const FUTURE_A = () => shift(SAM, "2026-12-08", "12:00", "17:00");
const FUTURE_B = () => shift(SAM, "2026-12-09", "12:00", "17:00");
const JOS = () => shift(JO, "2026-12-08", "17:00", "22:00");

test("On schedule unticked opens their upcoming shifts, tells the manager, and leaves past and other people's shifts", async () => {
  seed([PAST(), FUTURE_A(), FUTURE_B(), JOS()]);
  const res = await patch(SAM, { active: false });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.profile.active, false);
  assert.equal(body.releasedShifts, 2);
  assert.match(body.notice, /^2 upcoming shifts are now open on the schedule \(Tue, Dec 8, Wed, Dec 9\)/);
  assert.equal(owner(1), SAM, "a finished shift stays with who worked it");
  assert.equal(owner(2), null);
  assert.equal(owner(3), null);
  assert.equal(owner(4), JO);
});

test("a shift in progress right now is opened too: it has not finished", async () => {
  seed([shift(SAM, "2026-12-01", "09:00", "14:00")]);
  const body = await (await patch(SAM, { active: false })).json();
  assert.equal(body.releasedShifts, 1);
  assert.match(body.notice, /^1 upcoming shift is now open/);
  assert.equal(owner(1), null);
});

test("Archive takes them off the schedule and opens their shifts", async () => {
  seed([FUTURE_A()]);
  const res = await patch(SAM, { archived_at: true });
  assert.equal(res.status, 200);
  assert.equal(db.rows("profiles").find((p) => p.id === SAM)!.active, false);
  assert.equal(owner(1), null);
  assert.equal((await res.json()).releasedShifts, 1);
});

test("deactivating someone with no upcoming shifts says nothing about shifts", async () => {
  seed([PAST(), JOS()]);
  const body = await (await patch(SAM, { active: false })).json();
  assert.equal(body.releasedShifts, 0);
  assert.equal(body.notice, null);
  assert.equal(owner(1), SAM);
});

test("ticking On schedule back on, or editing something else, moves no shift", async () => {
  seed([FUTURE_A()]);
  assert.equal((await patch(SAM, { phone: "+12155550199" })).status, 200);
  assert.equal(owner(1), SAM);
  const back = await patch(SAM, { active: true });
  assert.deepEqual(Object.keys(await back.json()), ["profile"]);
  assert.equal(owner(1), SAM);
});

test("a shift given to someone else while their shifts are being opened stays with its new owner", async () => {
  seed([FUTURE_A(), FUTURE_B()]);
  // Between the read of Sam's shifts and the write that opens them, another
  // manager hands shift 1 to Jo.
  db.beforeWrite = (table) => {
    if (table !== "shifts") return;
    db.beforeWrite = null;
    db.rows("shifts").find((s) => s.id === 1)!.employee_id = JO;
  };
  const res = await patch(SAM, { active: false });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(owner(1), JO);
  assert.equal(owner(2), null);
  // The manager is told only about the shift that is now open.
  assert.equal(body.releasedShifts, 1);
  assert.match(body.notice, /^1 upcoming shift is now open/);
});

test("a refused save moves no shift", async () => {
  seed([FUTURE_A()]);
  db.missingColumns = { profiles: ["archived_at"] };
  const res = await patch(SAM, { archived_at: true });
  assert.equal(res.status, 503);
  assert.equal(owner(1), SAM);
});

test("if the shifts cannot be opened the save still stands and the manager is told", async () => {
  seed([FUTURE_A()]);
  db.missingColumns = { shifts: ["employee_id"] }; // the write to shifts is refused
  const res = await patch(SAM, { active: false });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.profile.active, false);
  assert.match(body.notice, /^Saved, but their upcoming shifts could not be opened/);
  assert.equal(owner(1), SAM);
});

test("if the shifts cannot be read the save still stands and the manager is told", async () => {
  seed([FUTURE_A()]);
  db.missingColumns = { shifts: ["position"] }; // the read of shifts is refused
  const body = await (await patch(SAM, { active: false })).json();
  assert.equal(body.profile.active, false);
  assert.match(body.notice, /^Saved, but their upcoming shifts could not be opened/);
});

test("the notice wording", () => {
  assert.equal(releasedNotice([]), null);
  assert.equal(
    releasedNotice([{ id: 1, starts_at: nyTime("2026-12-08", "12:00"), ends_at: nyTime("2026-12-08", "17:00"), position: null }]),
    "1 upcoming shift is now open on the schedule (Tue, Dec 8). Assign them from the Schedule page.",
  );
  assert.match(releaseFailedNotice("boom"), /\(boom\)\. They still show on the Schedule, flagged inactive/);
});

test("the notice names the days in date order, whatever order the shifts were made in", async () => {
  seed([FUTURE_B(), FUTURE_A()]);
  const body = await (await patch(SAM, { active: false })).json();
  assert.match(body.notice, /^2 upcoming shifts are now open on the schedule \(Tue, Dec 8, Wed, Dec 9\)/);
});

test("two opened shifts on one day name that day once", () => {
  assert.equal(
    releasedNotice([
      { id: 1, starts_at: nyTime("2026-12-08", "12:00"), ends_at: nyTime("2026-12-08", "17:00"), position: null },
      { id: 2, starts_at: nyTime("2026-12-08", "17:00"), ends_at: nyTime("2026-12-08", "22:00"), position: null },
    ]),
    "2 upcoming shifts are now open on the schedule (Tue, Dec 8). Assign them from the Schedule page.",
  );
});

// ---- 1b. the offboarding step ----------------------------------------------

test("the offboarding step marks them inactive and opens their upcoming shifts", async () => {
  seed([PAST(), FUTURE_A(), JOS()]);
  const actor = { me: { id: MANAGER, role: "owner" } as Profile, origin: "https://finance.withers-ventures.com" };
  db.tables.staff_lifecycle = [
    { id: 1, kind: "offboarding", employee_id: SAM, status: "open", form: { last_day: "2026-12-04" }, created_by: MANAGER, created_at: DB_NOW, updated_at: DB_NOW, completed_at: null },
  ];
  db.tables.staff_lifecycle_steps = [
    { id: 10, lifecycle_id: 1, key: "mark_inactive", seq: 1, mode: "auto", status: "pending", label: "Mark inactive", detail: {}, system: null, action: null, payload: {}, claimed_at: null, attempts: 0, worker_log: null, result: null, completed_by: null, completed_at: null },
  ];

  const rec = (await execute.runAutoSteps(1, actor)) as LifecycleWithSteps;

  assert.equal(rec.steps[0].status, "done");
  assert.equal(rec.steps[0].result, "Inactive; last day 2026-12-04; 1 upcoming shift opened");
  assert.equal(db.rows("profiles").find((p) => p.id === SAM)!.active, false);
  assert.equal(owner(1), SAM);
  assert.equal(owner(2), null);
  assert.equal(owner(3), JO);
});

test("the offboarding step fails, and can be re-run, when the shifts cannot be opened", async () => {
  seed([FUTURE_A()]);
  const actor = { me: { id: MANAGER, role: "owner" } as Profile, origin: "https://finance.withers-ventures.com" };
  db.tables.staff_lifecycle = [
    { id: 1, kind: "offboarding", employee_id: SAM, status: "open", form: { last_day: "2026-12-04" }, created_by: MANAGER, created_at: DB_NOW, updated_at: DB_NOW, completed_at: null },
  ];
  db.tables.staff_lifecycle_steps = [
    { id: 10, lifecycle_id: 1, key: "mark_inactive", seq: 1, mode: "auto", status: "pending", label: "Mark inactive", detail: {}, system: null, action: null, payload: {}, claimed_at: null, attempts: 0, worker_log: null, result: null, completed_by: null, completed_at: null },
  ];
  db.missingColumns = { shifts: ["position"] };

  const rec = (await execute.runAutoSteps(1, actor)) as LifecycleWithSteps;

  assert.equal(rec.steps[0].status, "failed");
  assert.match(String(rec.steps[0].result), /their shifts could not be opened/);
  assert.equal(owner(1), SAM);

  db.missingColumns = {};
  const rerun = (await execute.runAutoSteps(1, actor)) as LifecycleWithSteps;
  assert.equal(rerun.steps[0].status, "done");
  assert.equal(rerun.steps[0].result, "Inactive; last day 2026-12-04; 1 upcoming shift opened");
  assert.equal(owner(1), null);
});

// ---- 2. the grid never hides a shift ----------------------------------------

function findBoard(node: ReactNode): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findBoard(child);
      if (found) return found;
    }
    return null;
  }
  const element = node as ReactElement<{ children?: ReactNode }> | null;
  if (!element || typeof element !== "object" || !("props" in element)) return null;
  if (element.type === ScheduleBoard) return element as ReactElement<Record<string, unknown>>;
  return findBoard(element.props.children);
}

function html(board: ReactElement) {
  const router = { refresh() {}, push() {}, replace() {}, back() {}, forward() {}, prefetch() {} };
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router }, board));
}

/** The markup of one manager-matrix row, found by its label. */
function matrixRow(markup: string, label: string): string {
  const at = markup.indexOf(`>${label}</div>`);
  assert.ok(at >= 0, `a row labelled ${label}`);
  const start = markup.lastIndexOf('<div class="grid border-b', at);
  const tags = /<div\b|<\/div>/g;
  tags.lastIndex = start;
  let depth = 0;
  for (let m = tags.exec(markup); m; m = tags.exec(markup)) {
    depth += m[0] === "</div>" ? -1 : 1;
    if (depth === 0) return markup.slice(start, tags.lastIndex);
  }
  throw new Error(`unterminated row ${label}`);
}

async function page(week = "2026-12-07") { // a Monday: weeks run Monday to Sunday
  const board = findBoard(await SchedulePage({ searchParams: { week } }));
  assert.ok(board, "the page renders the board");
  return board;
}

test("a shift on an inactive person still shows: a flagged row for them that week", async () => {
  // Sam is inactive (set by SQL, or by a release that failed) with a shift still on her.
  seed([FUTURE_A(), JOS()]);
  db.rows("profiles").find((p) => p.id === SAM)!.active = false;

  const board = await page();
  const stray = board.props.inactiveEmployees as Profile[];
  assert.deepEqual(stray.map((p) => p.id), [SAM]);
  const row = matrixRow(html(board), "Sam Lee (inactive)");
  assert.match(row, /5\.0h · not on the schedule, reassign/);
  // Her shift's chip (12:00 to 5:00 PM, Tuesday) sits in her row, not just a row header.
  assert.match(row, /12:00 PM–5:00 PM/);
});

test("the inactive row never shows a login email or a raw id in place of a name", async () => {
  for (const noName of ["staff2@example.com", null]) {
    seed([FUTURE_A(), JOS()]);
    Object.assign(db.rows("profiles").find((p) => p.id === SAM)!, { active: false, full_name: noName });
    matrixRow(html(await page()), "No name set (00000000) (inactive)");
  }
});

test("the inactive row offers no + Add and no availability: nothing new is scheduled on them", async () => {
  seed([FUTURE_A(), JOS()]);
  db.rows("profiles").find((p) => p.id === SAM)!.active = false;
  const markup = html(await page());
  // An active row with no availability on file shows both.
  assert.match(matrixRow(markup, "Jo Park"), /\+ Add/);
  assert.match(matrixRow(markup, "Jo Park"), /no avail\./);
  const row = matrixRow(markup, "Sam Lee (inactive)");
  assert.doesNotMatch(row, /\+ Add/);
  assert.doesNotMatch(row, /no avail\./);
});

test("an inactive person's shift still counts in Hours by person, under their name", async () => {
  seed([FUTURE_A(), JOS()]);
  db.rows("profiles").find((p) => p.id === SAM)!.active = false;
  const markup = html(await page());
  const hours = markup.slice(markup.indexOf("Hours by person"));
  assert.match(hours, /Sam Lee<\/span> <span[^>]*>5\.0h/);
});

test("an inactive person's shift still counts in the projected labor cost", async () => {
  seed([FUTURE_A(), JOS()]);
  db.rows("profiles").find((p) => p.id === SAM)!.hourly_rate = 20;
  db.rows("profiles").find((p) => p.id === JO)!.hourly_rate = 10;
  db.rows("profiles").find((p) => p.id === SAM)!.active = false;
  const board = await page();
  // With no labor target loaded the board falls back to its own line:
  // 5h at $20 for her shift plus 5h at $10 for Jo's.
  const markup = html(cloneElement(board, { labor: null }));
  assert.match(markup, /projected labor \$150</);
});

test("no inactive row when nobody inactive holds a shift that week, and none for other weeks' shifts", async () => {
  seed([FUTURE_A(), JOS()]);
  db.rows("profiles").find((p) => p.id === SAM)!.active = false;
  const otherWeek = await page("2026-12-20");
  assert.deepEqual(otherWeek.props.inactiveEmployees, []);

  seed([FUTURE_A(), JOS()]);
  const allActive = await page();
  assert.deepEqual(allActive.props.inactiveEmployees, []);
  assert.doesNotMatch(html(allActive), /\(inactive\)/);
});

test("staff do not get the inactive rows", async () => {
  seed([FUTURE_A(), JOS()]);
  db.rows("profiles").find((p) => p.id === SAM)!.active = false;
  db.signIn(JO);
  const board = await page();
  assert.deepEqual(board.props.inactiveEmployees ?? [], []);
});

test("inactiveOwnersOfShifts lists each stray owner once, in order, and ignores open shifts", () => {
  assert.deepEqual(
    inactiveOwnersOfShifts(
      [{ employee_id: SAM }, { employee_id: null }, { employee_id: JO }, { employee_id: SAM }, { employee_id: MANAGER }],
      [MANAGER],
    ),
    [SAM, JO],
  );
});

// ---- 3a. coverage skips them -------------------------------------------------

const WEEK = "2026-12-06"; // Sunday
const DATES = Array.from({ length: 7 }, (_, i) => `2026-12-${String(6 + i).padStart(2, "0")}`);

function coveredWeek(opener: string) {
  return DATES.flatMap((d) => [shift(opener, d, "12:00", "17:00"), shift(JO, d, "17:00", "22:00")]);
}
function minutes(key: string, id: number) {
  return {
    id, key, value: 0, detail: {}, effective_from: "2026-01-01", review_by: "2027-12-31", source: "invented", method: null,
    recorded_by: null, recorded_at: "2026-01-01T00:00:00Z",
  };
}
function storeSetup() {
  return {
    store_hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, is_closed: false, opens: "12:00:00", closes: "22:00:00" })),
    store_hours_exceptions: [],
    // Zero open-up and close-down minutes: staffed hours are the open hours.
    control_settings: [minutes("staffing.open_up_minutes", 1), minutes("staffing.close_down_minutes", 2)],
  };
}
async function runCheck() {
  const res = await checkWeek.GET(new Request(`http://time.test/api/schedule/check-week?weekStart=${WEEK}`));
  return { status: res.status, body: await res.json() };
}

test("a shift on an inactive person covers nothing: the check reports the gap", async () => {
  seed(coveredWeek(SAM), storeSetup());
  assert.deepEqual((await runCheck()).body.gaps, []);

  db.rows("profiles").find((p) => p.id === SAM)!.active = false;
  const { status, body } = await runCheck();
  assert.equal(status, 200);
  assert.equal(body.gaps.length, 7);
  assert.deepEqual(body.gaps[0], { date: "2026-12-06", from: "12:00", to: "17:00" });
});

test("if the active flags cannot be read the check says unavailable, never a pass", async () => {
  seed(coveredWeek(SAM), storeSetup());
  db.missingColumns = { profiles: ["active"] };
  const { status, body } = await runCheck();
  assert.equal(status, 503);
  assert.deepEqual(body, { error: "coverage_unavailable" });
});

test("a week of only open shifts is still checked: its hours are gaps, not unavailable", async () => {
  seed(DATES.map((d) => shift(null, d, "12:00", "22:00")), storeSetup());
  const { status, body } = await runCheck();
  assert.equal(status, 200);
  assert.equal(body.gaps.length, 7);
  assert.deepEqual(body.gaps[0], { date: "2026-12-06", from: "12:00", to: "22:00" });
});

test("openIfInactive opens only the inactive person's shifts", () => {
  const rows = [{ employee_id: SAM }, { employee_id: JO }, { employee_id: null }];
  assert.deepEqual(openIfInactive(rows, new Set([SAM])), [{ employee_id: null }, { employee_id: JO }, { employee_id: null }]);
});

// ---- 3b. reminders skip them -------------------------------------------------

async function tick() {
  const res = await cron.GET(new Request("http://time.test/api/cron/missed-clockins"));
  assert.equal(res.status, 200);
  return res.json();
}

test("no pre-shift reminder goes to an inactive person, and an active one still gets theirs", async () => {
  // Both shifts start 20 minutes from now (lead time 30).
  const start = new Date(NOW + 20 * 60000);
  const hh = (d: Date) => d.toISOString();
  seed([
    { ...shift(SAM, "2026-12-01", "10:20", "15:00"), starts_at: hh(start) },
    { ...shift(JO, "2026-12-01", "10:20", "15:00"), starts_at: hh(start) },
  ]);
  db.rows("profiles").find((p) => p.id === SAM)!.active = false;
  const out = await tick();
  assert.deepEqual(out.reminded, [2]);
  assert.deepEqual(db.rows("notifications").map((n) => n.user_id), [JO]);
});

test("no missed-clock-in alert for an inactive person's shift, and an active one still alerts", async () => {
  // Both started 10 minutes ago (employee grace 5) and nobody clocked in.
  const start = new Date(NOW - 10 * 60000).toISOString();
  seed([
    { ...shift(SAM, "2026-12-01", "09:50", "14:00"), starts_at: start },
    { ...shift(JO, "2026-12-01", "09:50", "14:00"), starts_at: start },
  ]);
  db.rows("profiles").find((p) => p.id === SAM)!.active = false;
  const out = await tick();
  assert.equal(out.checked, 1);
  assert.deepEqual(out.flaggedEmployee, [2]);
});

test("if the active flags cannot be read, reminders are not silenced", async () => {
  const start = new Date(NOW + 20 * 60000).toISOString();
  seed([{ ...shift(SAM, "2026-12-01", "10:20", "15:00"), starts_at: start }]);
  db.missingColumns = { profiles: ["active"] };
  const out = await tick();
  assert.deepEqual(out.reminded, [1]);
});
