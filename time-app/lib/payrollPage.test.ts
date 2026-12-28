// The payroll page (components/finance/PayrollVerify.tsx, bj-finance #519),
// rendered into a DOM (happy-dom) and used the way a manager uses it, with
// fetch answered here. Pins its order, what is closed, and that it never says a
// submitted run has to be keyed by hand. Invented people.   npm test

import { after, afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { Window } from "happy-dom";

import { loadAppModule } from "./testing/fakeSupabase.ts";
import type { CheckGroup, Finding } from "./payroll/verify.ts";

const browser = new Window({ url: "http://finance.localhost/payroll" });
for (const key of ["window", "self", "document", "navigator", "localStorage", "Node", "HTMLElement", "Event", "getComputedStyle", "MutationObserver"]) {
  Object.defineProperty(globalThis, key, {
    value: (browser as unknown as Record<string, unknown>)[key],
    configurable: true,
    writable: true,
  });
}
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const require = createRequire(import.meta.url);
const React = require("react") as typeof import("react");
const { act } = React as unknown as { act: (fn: () => void | Promise<void>) => Promise<void> };
const { createRoot } = require("react-dom/client") as typeof import("react-dom/client");
const { default: PayrollVerify } = await loadAppModule<{
  default: (p: { defaultWindowEnd: string; meId: string }) => React.ReactElement;
}>("components/finance/PayrollVerify.tsx");

const END = "2030-01-06";
const EARLIER = "2029-12-23";
const BUILT_AT = "2030-01-07T15:00:00Z";

const finding = (over: Partial<Finding>): Finding => ({
  check: "3.5", title: "Rulebook title", rule: "the spec's rule text", key: "k", status: "needs_fix", severity: "error", summary: "", evidence: {},
  ...over,
});
const FIX: CheckGroup = {
  check: "3.5", title: "Rulebook title", rule: "the spec's rule text",
  findings: [
    finding({
      key: "3.5:deal:1", summary: "Thu Jan 3 Test Co: 0 of 1 crew punched.", resolution: "the rulebook's own line", evidence: { deal_id: 1 },
      fixes: [{ kind: "add", label: "Add Test Person's punch", date: "2030-01-03", shifts: [] }],
    }),
  ],
};
const NOTES: CheckGroup = {
  check: "1.15", title: "Changed after submittal", rule: "rule",
  findings: [
    finding({ check: "1.15", key: "n", status: "auto_resolved", severity: "warn", summary: "shift 9 was changed", resolution: "Reported", evidence: { notes: ['before: {"id":9}'] } }),
  ],
};

function verify(end: string, groups: CheckGroup[], over: Record<string, unknown> = {}) {
  const findings = groups.flatMap((g) => g.findings);
  const count = (s: string) => findings.filter((f) => f.status === s).length;
  return {
    window: end === END ? { start: "2029-12-24", end, payDate: "2030-01-09" } : { start: "2029-12-10", end, payDate: "2029-12-26" },
    findings, groups, flags: [], staff: [],
    counts: { total: findings.length, autoResolved: count("auto_resolved"), needsRuling: 0, ruled: 0, defaulted: 0, needsFix: count("needs_fix") },
    ready: count("needs_fix") === 0, submittal: null, submittalState: "not_submitted", today: "2030-01-07", otherSubmittals: [],
    migrations: { storeHours: true, rulings: true, submittals: true },
    ...over,
  };
}

const ROW = {
  person: "Test Person", display: "Person, Test", qbo_employee_id: "Q", salaried: false, hours: 10, regular_hours: 10, hours_owed: 10,
  overtime_hours: 0, offcycle_hours: 0, pool_cents: 500, catering_cents: 0, olo_cents: 0, tips_cents: 500, solo_close_cents: 0, travel_cents: 0,
  pay_type: "hourly", hourly_rate: 15, wages_cents: 15000, wages_basis: "hourly", catering_hours: 0, premium_hours: 0, premium_cents: 0,
  evidence: { punch_ids: [], punches: [], week_hours: [10, 0], solo_close_nights: [], solo_close_by_choice: [], pool_rule: "by hours", catering_events: [], pastry_shifts_covered: 0, owner: false },
};
function sheet(over: Record<string, unknown> = {}) {
  const meta = { id: 1, window_end: END, status: "built", requested_at: BUILT_AT, started_at: BUILT_AT, built_at: BUILT_AT, built_by: "test", source_fingerprint: "abc", open_items: 0, error: null };
  return {
    available: true, latest: meta, changedAt: null, builds: 1,
    built: {
      ...meta,
      sheet: {
        sheet_version: 4, window: { start: "2029-12-24", end: END, pay_date: "2030-01-09", weeks: [["2029-12-24", "2029-12-30"], ["2029-12-31", END]] },
        rows: [ROW], totals: { hours: 10, regular_hours: 10, overtime_hours: 0, wages_cents: 15000, tips_cents: 500, solo_close_cents: 0, travel_cents: 0, premium_cents: 0 },
        solo_close_nights: [{ night: "2029-12-28", person: "Test Person", closed_at: "2029-12-29T03:30:00Z", tail_hours: 5, awarded: true, cents: 3000, routed: false, reason: "solo" }],
        open_items: [], flags: [], ...over,
      },
    },
  };
}

const realFetch = globalThis.fetch;
let unmount: (() => Promise<void>) | null = null;
afterEach(async () => {
  await unmount?.();
  unmount = null;
  globalThis.fetch = realFetch;
});
after(async () => {
  await browser.happyDOM.close();
});

type Answer = (url: string, init?: RequestInit) => Response | Promise<Response>;

async function open(answer: Answer) {
  const calls: string[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    return answer(url, init);
  }) as typeof fetch;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  unmount = async () => {
    await act(() => root.unmount());
    container.remove();
  };
  await act(async () => root.render(React.createElement(PayrollVerify, { defaultWindowEnd: END, meId: "me" })));
  const text = () => (container.textContent ?? "").replace(/\s+/g, " ");
  const buttons = () => [...container.querySelectorAll("button")] as unknown as HTMLButtonElement[];
  return {
    calls, text, container,
    button: (name: string) => buttons().find((b) => b.textContent === name),
    click: (name: string) => act(async () => buttons().find((b) => b.textContent === name)!.click()),
    closed: () => ([...container.querySelectorAll("details")] as unknown as HTMLDetailsElement[]).filter((d) => !d.open).map((d) => d.textContent ?? ""),
    pick: (end: string) =>
      act(async () => {
        const select = container.querySelector("select") as unknown as HTMLSelectElement;
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(select), "value")!.set!.call(select, end);
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }),
  };
}

const answers = (v: (end: string) => unknown, s: unknown = sheet()): Answer => (url) => {
  const end = new URL(url, "http://finance.localhost").searchParams.get("window_end") ?? "";
  return Response.json(url.startsWith("/api/payroll/sheet") ? s : v(end));
};

test("the checks run on opening, what holds the run comes first, and the notes are closed at the end", async () => {
  const page = await open(answers((end) => verify(end, [NOTES, FIX])));
  assert.ok(page.calls.includes(`GET /api/payroll/verify?window_end=${END}`));
  const text = page.text();
  const order = ["Pay date Wed, Jan 9", "1 left", "Catering crew didn't clock in", "Add Test Person's punch", "Pay table", "Submit payroll", "Nothing to do here", "Changed after an earlier run was paid"].map((t) => text.indexOf(t));
  assert.ok(order.every((at) => at >= 0), `missing: ${order}`);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.ok(page.closed().some((d) => d.includes('{"id":9}')), "raw rows are closed");
  assert.ok(page.closed().some((d) => d.includes("the rulebook's own line")), "the rulebook's line is in Details");
  assert.equal(page.button("Submit payroll")!.disabled, true);
  assert.match(text, /Fix the item at the top of the payroll page first/);
});

test("the pay table keeps the wages on screen and names the columns nobody has", async () => {
  const flags = [{ code: "travel.waiting", clause: "§4.6", message: "2 Travel Reimbursement(s) still waiting" }, { code: "other", clause: "x", message: "Another flag" }];
  const page = await open(answers((end) => verify(end, []), sheet({ flags, open_items: [{ code: "o", clause: "x", message: "An open item" }] })));
  const heads = [...page.container.querySelectorAll("th")].map((h) => h.textContent);
  assert.deepEqual(heads.slice(0, 5), ["Employee", "Regular hours", "Paycheck tips", "Rate", "Wages"]);
  assert.match(page.text(), /Nobody has any this period: overtime hours, solo close, catering premium, marketing hours, marketing cost, travel reimbursement/);
  assert.match(page.text(), /1 of 1 paid the \$30/);
  assert.match(page.text(), /Fix: An open item/);
  assert.equal([...page.container.querySelectorAll('a[href="/payroll/reimbursements"]')].length, 1);
  assert.doesNotMatch(page.text(), /leaves their salaries out/);
  await unmount!();
  const salaried = { ...ROW, person: "Test Manager", display: "Manager, Test", salaried: true, hourly_rate: null, wages_cents: null, wages_basis: "salary" };
  const mixed = await open(answers((end) => verify(end, []), sheet({ rows: [ROW, salaried] })));
  assert.match(mixed.text(), /The wages total leaves their salaries out/);
});

test("Submit warns that it pays people through QuickBooks, then says the Mac is running it", async () => {
  let submitted = false;
  const page = await open((url, init) => {
    if (init?.method === "POST") {
      submitted = true;
      return Response.json({});
    }
    const over = submitted
      ? { submittalState: "submitted", submittal: { submitted_by: "me", submitted_at: BUILT_AT, window_end: END, status: "submitted_pending_stage" }, flags: [{ key: "f", message: "A flag for the submitter" }] }
      : {};
    return answers((end) => verify(end, [], over))(url, init);
  });
  assert.match(page.text(), /Pays everyone in the table above on Wed, Jan 9/);
  await page.click("Submit payroll");
  assert.match(page.text(), /This pays people/);
  await page.click("Not yet");
  assert.equal(submitted, false);
  await page.click("Submit payroll");
  await page.click("Submit and pay");
  assert.equal(submitted, true);
  assert.match(page.text(), /The office Mac is running it in QuickBooks/);
  assert.match(page.text(), /A flag for the submitter/);
  assert.doesNotMatch(page.text(), /key the pay run/i);
  assert.equal(page.button("Submit payroll"), undefined);
});

test("changing the period checks that one, and a late answer about the old one is dropped", async () => {
  let release!: (r: Response) => void;
  const late = new Promise<Response>((r) => (release = r));
  const page = await open((url, init) =>
    url === `/api/payroll/verify?window_end=${END}` ? late : answers((end) => verify(end, []))(url, init),
  );
  await page.pick(EARLIER);
  assert.match(page.text(), /Pay date Wed, Dec 26/);
  await act(async () => release(Response.json(verify(END, [FIX]))));
  assert.match(page.text(), /Pay date Wed, Dec 26/);
  assert.doesNotMatch(page.text(), /Catering crew didn't clock in/);
});

test("a failed check says so, and a database behind the page says what is switched off", async () => {
  const page = await open((url) => (url.startsWith("/api/payroll/sheet") ? new Response("", { status: 500 }) : new Response("", { status: 500 })));
  assert.match(page.text(), /could not be checked \(500\)/);
  await unmount!();
  const behind = await open(answers((end) => verify(end, [], { migrations: { storeHours: false, rulings: false, submittals: true } }), { available: false, reason: "no table" }));
  assert.match(behind.text(), /Run migration 24/);
  assert.match(behind.text(), /Run migration 27/);
});
