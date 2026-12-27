// Undo and Redo on the schedule, driven the way a manager drives them: the
// board rendered into a DOM (happy-dom) inside the app's UndoProvider, the
// buttons clicked, and the board's requests answered by the real routes over
// the stand-in Supabase (lib/testing/fakeSupabase.ts).
//
// 2026-11-12: "Copy last week" was pressed by mistake and there was no way
// back short of deleting each copy by hand. These pin that it now has one.
//
//   npm test

import { after, afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { Window } from "happy-dom";

import { loadAppModule, startFakeSupabase, type FakeSupabase } from "./testing/fakeSupabase.ts";

const browser = new Window({ url: "http://time.localhost/schedule" });
for (const key of ["window", "self", "document", "navigator", "Node", "HTMLElement", "HTMLInputElement", "HTMLSelectElement", "HTMLTextAreaElement", "Event", "MouseEvent", "KeyboardEvent", "getComputedStyle", "MutationObserver"]) {
  Object.defineProperty(globalThis, key, {
    value: (browser as unknown as Record<string, unknown>)[key],
    configurable: true,
    writable: true,
  });
}
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
Object.defineProperty(globalThis, "BroadcastChannel", { value: undefined, configurable: true, writable: true });
const warn = console.warn;
console.warn = (...args: unknown[]) => {
  if (typeof args[0] === "string" && args[0].includes("Multiple GoTrueClient instances")) return;
  warn(...args);
};

const require = createRequire(import.meta.url);
const React = require("react") as typeof import("react");
const { act } = React as unknown as { act: (fn: () => void | Promise<void>) => Promise<void> };
const { createRoot } = require("react-dom/client") as typeof import("react-dom/client");
const { AppRouterContext } = require("next/dist/shared/lib/app-router-context.shared-runtime.js") as {
  AppRouterContext: import("react").Context<unknown>;
};

type Handler = (request: Request, ctx: { params: { id: string } }) => Promise<Response>;
const { default: ScheduleBoard } = await loadAppModule<{ default: (props: never) => React.ReactElement }>("components/ScheduleBoard.tsx");
const { default: UndoProvider } = await loadAppModule<{ default: (props: { children?: React.ReactNode }) => React.ReactElement }>("components/UndoProvider.tsx");
const shiftById = await loadAppModule<{ PATCH: Handler; DELETE: Handler }>("app/api/shifts/[id]/route.ts");
const shiftsRoute = await loadAppModule<{ POST: (request: Request) => Promise<Response> }>("app/api/shifts/route.ts");
const { default: AvailabilityCalendar } = await loadAppModule<{ default: (props: never) => React.ReactElement }>("components/AvailabilityCalendar.tsx");
const availabilityRoute = await loadAppModule<{ POST: (request: Request) => Promise<Response> }>("app/api/availability/route.ts");
const availabilityById = await loadAppModule<{ DELETE: Handler }>("app/api/availability/[id]/route.ts");
const copyWeek = await loadAppModule<{ POST: (request: Request) => Promise<Response> }>("app/api/shifts/copy-week/route.ts");

after(async () => {
  await browser.happyDOM.close();
  console.warn = warn;
});

const MANAGER = "00000000-0000-0000-0000-00000000000a";
const SAM = "00000000-0000-0000-0000-00000000000b";
const WEEK = "2030-09-15"; // a Sunday
const LAST_TUE = "2030-09-10";
const THIS_TUE = "2030-09-17";
const edt = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00-04:00`).toISOString();

let db: FakeSupabase;
let refreshes: number;
const realFetch = globalThis.fetch;

beforeEach(() => {
  db = startFakeSupabase({
    profiles: [
      { id: MANAGER, role: "manager", active: true, full_name: "Test Manager", phone: null, hourly_rate: 20 },
      { id: SAM, role: "employee", active: true, full_name: "Sam Test", phone: null, hourly_rate: 15 },
    ],
    shifts: [
      { id: 1, employee_id: SAM, location_id: 1, starts_at: edt(LAST_TUE, "12:00"), ends_at: edt(LAST_TUE, "17:00"), position: "PENN Opener", notes: null, published: true },
      { id: 2, employee_id: SAM, location_id: 1, starts_at: edt(THIS_TUE, "18:00"), ends_at: edt(THIS_TUE, "22:00"), position: "PENN Closer", notes: null, published: true },
    ],
    locations: [{ id: 1, name: "Store", is_default: true }],
    shift_types: [],
    shift_requests: [],
    shift_notices: [],
    annotations: [],
    availability: [],
    availability_notices: [],
    notifications: [],
  });
  db.signIn(MANAGER);
  refreshes = 0;
  const supabase = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.startsWith("/api/")) return supabase(input, init);
    const method = init?.method ?? "GET";
    const request = new Request(`http://time.localhost${url}`, { method, body: init?.body, headers: init?.headers });
    const byId = url.match(/^\/api\/shifts\/(\d+)$/);
    if (byId && method === "PATCH") return shiftById.PATCH(request, { params: { id: byId[1] } });
    if (byId && method === "DELETE") return shiftById.DELETE(request, { params: { id: byId[1] } });
    if (url === "/api/shifts" && method === "POST") return shiftsRoute.POST(request);
    if (url === "/api/shifts/copy-week" && method === "POST") return copyWeek.POST(request);
    const availId = url.match(/^\/api\/availability\/(\d+)$/);
    if (availId && method === "DELETE") return availabilityById.DELETE(request, { params: { id: availId[1] } });
    if (url === "/api/availability" && method === "POST") return availabilityRoute.POST(request);
    throw new Error(`the board asked for ${method} ${url}, which this test does not answer`);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const router = { refresh() { refreshes++; }, push() {}, replace() {}, back() {}, forward() {}, prefetch() {} };

/** The board for WEEK, as the page would load it, inside the app's undo history. */
async function onSchedule(fn: (page: HTMLElement) => Promise<void>, today = WEEK) {
  const shifts = db.rows("shifts").map((s) => ({ ...s, profiles: { id: SAM, full_name: "Sam Test" } }));
  const board = React.createElement(ScheduleBoard, {
    isManager: true,
    weekStart: WEEK,
    shifts,
    employees: db.rows("profiles"),
    locations: db.rows("locations"),
    dropRequests: [],
    shiftTypes: [],
    availability: db.rows("availability"),
    today,
  } as never) as unknown as React.ReactElement;
  await onPage(board, fn);
}

async function onPage(screen: React.ReactElement, fn: (page: HTMLElement) => Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(() =>
      root.render(React.createElement(AppRouterContext.Provider, { value: router }, React.createElement(UndoProvider, null, screen))),
    );
    await fn(container);
  } finally {
    await act(() => root.unmount());
    container.remove();
  }
}

const text = (page: HTMLElement) => (page.textContent ?? "").replace(/\s+/g, " ");
function button(page: HTMLElement, label: string): HTMLButtonElement {
  const b = [...page.querySelectorAll("button")].find((x) => x.textContent?.trim() === label);
  assert.ok(b, `no "${label}" button`);
  return b as unknown as HTMLButtonElement;
}
async function click(el: Element) {
  await act(async () => void el.dispatchEvent(new browser.MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }) as never));
}
async function key(k: string, opts: { shift?: boolean; target?: Element } = {}) {
  await act(async () =>
    void (opts.target ?? document.body).dispatchEvent(
      new browser.KeyboardEvent("keydown", { key: k, ctrlKey: true, shiftKey: opts.shift ?? false, bubbles: true, cancelable: true }) as never,
    ),
  );
}
/** Type into a field, past React's own value tracking, the way a browser's input event does. */
async function fill(field: Element, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(browser.HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new browser.Event("input", { bubbles: true }) as never);
  });
}
const copiesOnTuesday = () => db.rows("shifts").filter((s) => s.starts_at === edt(THIS_TUE, "12:00")).length;

test("Copy last week can be undone and redone from the bar", async () => {
  await onSchedule(async (page) => {
    assert.doesNotMatch(text(page), /Undo/, "no bar before anything is done");

    await click(button(page, "Copy last week"));
    assert.equal(copiesOnTuesday(), 1);
    assert.match(text(page), /Copied 1 shift from last week/);

    await click(button(page, "Undo"));
    assert.equal(copiesOnTuesday(), 0, "the copy is gone");
    assert.equal(db.rows("shifts").length, 2, "nothing else is touched");
    assert.match(text(page), /Undone: Copied 1 shift from last week/);

    await click(button(page, "Redo"));
    assert.equal(copiesOnTuesday(), 1);
    assert.match(text(page), /Redone: Copied 1 shift from last week/);
    assert.ok(refreshes >= 3, "the page reloads its data after each step");
  });
});

test("Ctrl+Z undoes and Ctrl+Shift+Z redoes, but not while typing in a field", async () => {
  await onSchedule(async (page) => {
    await click(button(page, "Copy last week"));
    assert.equal(copiesOnTuesday(), 1);

    const field = document.createElement("input");
    page.appendChild(field);
    await key("z", { target: field });
    assert.equal(copiesOnTuesday(), 1, "a field keeps its own undo");

    await key("z");
    assert.equal(copiesOnTuesday(), 0);
    await key("z", { shift: true });
    assert.equal(copiesOnTuesday(), 1);
  });
});

test("a deleted shift comes back with Undo, and goes again with Redo", async () => {
  await onSchedule(async (page) => {
    const closer = [...page.querySelectorAll("*")].find((el) => el.children.length === 0 && /PENN Closer/.test(el.textContent ?? ""));
    assert.ok(closer, "the closer shift is on the board");
    await click(closer!);
    await click(button(page, "Delete"));
    assert.equal(db.rows("shifts").some((s) => s.position === "PENN Closer"), false);
    assert.match(text(page), /Deleted Sam's shift, Tue, Sep 17/);

    await click(button(page, "Undo"));
    const back = db.rows("shifts").find((s) => s.position === "PENN Closer");
    assert.ok(back, "the shift is back");
    assert.equal(back!.employee_id, SAM);
    assert.equal(back!.starts_at, edt(THIS_TUE, "18:00"));

    await click(button(page, "Redo"));
    assert.equal(db.rows("shifts").some((s) => s.position === "PENN Closer"), false);
  });
});

test("the undo bar calls a person with no usable name 'someone'", async () => {
  Object.assign(db.rows("profiles").find((p) => p.id === SAM)!, { full_name: "staff2@example.com" });
  await onSchedule(async (page) => {
    const closer = [...page.querySelectorAll("*")].find((el) => el.children.length === 0 && /PENN Closer/.test(el.textContent ?? ""));
    await click(closer!);
    await click(button(page, "Delete"));
    assert.match(text(page), /Deleted someone's shift, Tue, Sep 17/);
  });
});

// ---- Availability a manager adds for someone -------------------------------------

/** The cell control that adds availability for Sam on `day`, or undefined when the day has none. */
const addFor = (page: HTMLElement, day: string) =>
  [...page.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === `Add availability for Sam Test, ${day}`);
/** The input inside the popup's label that reads like `label`. */
function labelled(page: HTMLElement, label: RegExp): Element {
  const input = [...page.querySelectorAll("label")].find((l) => label.test(l.textContent ?? ""))?.querySelector("input");
  assert.ok(input, `no ${label} field`);
  return input!;
}
const savedBlocks = () =>
  db.rows("availability").map((r) => [r.employee_id, r.specific_date ?? null, r.weekday ?? null, r.preference, r.start_time, r.end_time, r.status]);

test("a manager adds a scooper's availability from the schedule, and can undo and redo it", async () => {
  await onSchedule(async (page) => {
    await click(addFor(page, "Tue, Sep 17")!);
    assert.match(text(page), /Add availability for Sam Test, Tue, Sep 17/);
    await click(button(page, "Save"));
    const block = [SAM, THIS_TUE, null, "unavailable", "09:00:00", "17:00:00", "approved"];
    assert.deepEqual(savedBlocks(), [block]);
    assert.doesNotMatch(text(page), /Can't work/, "the popup closes");
    assert.match(text(page), /Added availability for Sam Test, Tue, Sep 17/);
    assert.equal(refreshes, 1, "the grid reloads");

    await click(button(page, "Undo"));
    assert.deepEqual(savedBlocks(), []);
    await click(button(page, "Redo"));
    assert.deepEqual(savedBlocks(), [block]);
    await click(button(page, "Undo"));
    assert.deepEqual(savedBlocks(), [], "Undo after Redo removes the row Redo added");
  });
});

test("the hours and the note a manager types are what is saved", async () => {
  await onSchedule(async (page) => {
    await click(addFor(page, "Tue, Sep 17")!);
    const [start, end] = page.querySelectorAll('input[type="time"]');
    await fill(start, "12:30");
    await fill(end, "18:00");
    await fill(labelled(page, /^Note/), "Lab until noon");
    await click(button(page, "Save"));
    assert.deepEqual(savedBlocks(), [[SAM, THIS_TUE, null, "unavailable", "12:30:00", "18:00:00", "approved"]]);
    assert.equal(db.rows("availability")[0].note, "Lab until noon");
  });
});

test("a save that is refused says why in the popup, and leaves nothing to undo", async () => {
  await onSchedule(async (page) => {
    await click(addFor(page, "Tue, Sep 17")!);
    // The page was opened as a manager, who has since been made an employee.
    db.tables.profiles.find((p) => p.id === MANAGER)!.role = "employee";
    await click(button(page, "Save"));
    assert.match(text(page), /Add availability for Sam Test, Tue, Sep 17.*Managers only/);
    assert.deepEqual(savedBlocks(), []);
    assert.doesNotMatch(text(page), /Undo/);
  });
});

test("a manager can add a day every week, all day, that the person prefers to work", async () => {
  await onSchedule(async (page) => {
    await click(addFor(page, "Tue, Sep 17")!);
    await click(labelled(page, /Prefers to work/));
    await click(labelled(page, /All day/));
    await click(labelled(page, /Repeats every Tue/));
    await click(button(page, "Save"));
    assert.deepEqual(savedBlocks(), [[SAM, null, 2, "preferred", null, null, "approved"]]);
    const { repeat_from, repeat_until } = db.rows("availability")[0];
    assert.deepEqual([repeat_from, repeat_until], [THIS_TUE, "2030-12-17"], "from the day clicked, for three months unless moved");
    assert.match(text(page), /Added availability for Sam Test, every Tue/);
  });
});

test("a weekly block needs a last date that is not gone by, and stops on the one picked", async () => {
  await onSchedule(async (page) => {
    await click(addFor(page, "Tue, Sep 17")!);
    await click(labelled(page, /Repeats every Tue/));
    await fill(labelled(page, /^Until/), "2030-09-14");
    await click(button(page, "Save"));
    assert.match(text(page), /The repeat-until date can't be in the past\./);
    await fill(labelled(page, /^Until/), "2030-09-16");
    await click(button(page, "Save"));
    assert.match(text(page), /The repeat-until date can't be before the day it starts\./);
    assert.deepEqual(savedBlocks(), []);

    await fill(labelled(page, /^Until/), "2030-10-29");
    await click(button(page, "Save"));
    assert.deepEqual(db.rows("availability").map((r) => [r.weekday, r.repeat_until]), [[2, "2030-10-29"]]);
  });
});

test("availability cannot be added to a day gone by or over approved time off", async () => {
  const timeOff = { employee_id: SAM, weekday: null, start_time: null, end_time: null, is_available: false, preference: "available" };
  db.tables.availability.push(
    { ...timeOff, id: 90, specific_date: "2030-09-19", status: "approved" },
    { ...timeOff, id: 91, specific_date: "2030-09-20", status: "pending" },
  );
  await onSchedule(async (page) => {
    // Compared as day names: a failed assert on an element prints the whole DOM and runs out of memory.
    const week = ["Sun, Sep 15", "Mon, Sep 16", "Tue, Sep 17", "Wed, Sep 18", "Thu, Sep 19", "Fri, Sep 20", "Sat, Sep 21"];
    assert.deepEqual(
      week.filter((day) => addFor(page, day) !== undefined),
      ["Tue, Sep 17", "Wed, Sep 18", "Fri, Sep 20", "Sat, Sep 21"],
      "today on, but not the approved day off; one still pending does not stop it",
    );
  }, THIS_TUE);
});

test("My Availability still adds the signed-in person's own", async () => {
  db.signIn(SAM);
  const calendar = React.createElement(AvailabilityCalendar, {
    monthKey: "2030-09", gridStart: "2030-09-01", specific: [], recurring: [], timeOff: [], today: WEEK,
  } as never) as unknown as React.ReactElement;
  await onPage(calendar, async (page) => {
    const day = (n: string) => [...page.querySelectorAll("span")].find((x) => x.textContent === n)!;
    await click(day("14"));
    assert.doesNotMatch(text(page), /Add preference/, "a day gone by is locked");
    await click(day("17"));
    assert.match(text(page), /Add preference — Tue, Sep 17/);
    await click(button(page, "Save"));
    assert.deepEqual(savedBlocks(), [[SAM, THIS_TUE, null, "unavailable", "09:00:00", "17:00:00", "approved"]]);
    assert.doesNotMatch(text(page), /Add preference/);
    assert.equal(refreshes, 1, "the calendar reloads");
  });
});

test("My Availability shows a weekly block from its first day, and Undo puts a removed one back with it", async () => {
  db.signIn(SAM);
  const row = { id: 95, employee_id: SAM, weekday: 2, specific_date: null, start_time: null, end_time: null, is_available: true, status: "approved", preference: "unavailable", note: null, repeat_from: THIS_TUE, repeat_until: "2030-12-17" };
  db.tables.availability.push(row);
  const calendar = React.createElement(AvailabilityCalendar, {
    monthKey: "2030-09", gridStart: "2030-09-01", specific: [], recurring: [row], timeOff: [], today: WEEK,
  } as never) as unknown as React.ReactElement;
  await onPage(calendar, async (page) => {
    const chips = [...page.querySelectorAll("button")].filter((b) => b.textContent?.startsWith("\u21bb"));
    assert.equal(chips.length, 4, "Sep 17 and 24, Oct 1 and 8; not Sep 3 or 10");
    await click(chips[0]);
    assert.match(text(page), /Every Tue from Tue, Sep 17 until Tue, Dec 17/);
    await click(button(page, "Remove"));
    assert.deepEqual(savedBlocks(), []);
    await click(button(page, "Undo"));
    assert.deepEqual(db.rows("availability").map((r) => [r.weekday, r.repeat_from, r.repeat_until]), [[2, THIS_TUE, "2030-12-17"]]);
  });
});

test("My Availability shows a weekly block saved with no first date on every one of its weekdays, and Undo puts it back, before migration 64 too", async () => {
  db.missingColumns = { availability: ["repeat_from"] };
  db.signIn(SAM);
  const row = { id: 96, employee_id: SAM, weekday: 2, specific_date: null, start_time: null, end_time: null, is_available: true, status: "approved", preference: "unavailable", note: null, repeat_until: "2030-12-17" };
  db.tables.availability.push(row);
  const calendar = React.createElement(AvailabilityCalendar, {
    monthKey: "2030-09", gridStart: "2030-09-01", specific: [], recurring: [row], timeOff: [], today: WEEK,
  } as never) as unknown as React.ReactElement;
  await onPage(calendar, async (page) => {
    const chips = [...page.querySelectorAll("button")].filter((b) => b.textContent?.startsWith("\u21bb"));
    assert.equal(chips.length, 6, "every Tuesday from Sep 3 to Oct 8");
    await click(chips[0]);
    assert.match(text(page), /Every Tue until Tue, Dec 17/);
    await click(button(page, "Remove"));
    assert.deepEqual(savedBlocks(), []);
    await click(button(page, "Undo"));
    assert.deepEqual(db.rows("availability").map((r) => [r.weekday, r.repeat_until]), [[2, "2030-12-17"]]);
  });
});
