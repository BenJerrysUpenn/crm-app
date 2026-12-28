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
  globalThis.fetch = (async (url: string, init?: RequestInit) => answer(url, init)) as typeof fetch;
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
    text, container,
    button: (name: string) => buttons().find((b) => b.textContent === name),
    click: (name: string) => act(async () => buttons().find((b) => b.textContent === name)!.click()),
    /** What is inside the closed sections that open on this summary line. */
    closed: (summary: string) =>
      ([...container.querySelectorAll("details")] as unknown as HTMLDetailsElement[])
        .filter((d) => !d.open && d.querySelector("summary")?.textContent?.startsWith(summary))
        .map((d) => d.textContent ?? ""),
    /** Pick this value in the one menu that offers it: a period, or somebody to pay. */
    pick: (value: string) =>
      act(async () => {
        const select = container.querySelector(`option[value="${value}"]`)!.closest("select")!;
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(select), "value")!.set!.call(select, value);
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }),
  };
}

const answers = (v: (end: string) => unknown, s: unknown = sheet()): Answer => (url) => {
  const end = new URL(url, "http://finance.localhost").searchParams.get("window_end") ?? "";
  return Response.json(url.startsWith("/api/payroll/sheet") ? s : v(end));
};

/** Every phrase is on the page, in this order. */
function assertInOrder(text: string, phrases: string[]) {
  const at = phrases.map((t) => text.indexOf(t));
  assert.ok(at.every((n) => n >= 0), `missing: ${phrases.filter((_, i) => at[i] < 0).join(", ")}`);
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
}

test("on opening, what holds the run comes first, then a standing choice, the pay table, Submit and the notes", async () => {
  const standing = finding({
    check: "3.7", key: "c", status: "needs_ruling", severity: "warn", summary: "Olo tips for Fri Jan 4",
    defaultChoice: "staff", defaultPayee: { id: "p", name: "Test Payee" }, candidates: [{ id: "p", name: "Test Payee" }],
  });
  const page = await open(answers((end) => verify(end, [NOTES, { check: "3.7", title: "t", rule: "r", findings: [standing] }, FIX])));
  assertInOrder(page.text(), [
    "Pay date Wed, Jan 9", "1 left", "Catering crew didn't clock in", "Add Test Person's punch", "Olo tips with no bake shift",
    "Pay table", "Submit payroll", "Nothing to do here", "Changed after an earlier run was paid",
  ]);
});

test("a run with something to fix cannot be submitted, and the page says why", async () => {
  const page = await open(answers((end) => verify(end, [FIX])));
  assert.equal(page.button("Submit payroll")!.disabled, true);
  assert.match(page.text(), /Fix the item at the top of the payroll page first/);
});

test("the notes, the raw rows and the rulebook's own words are closed until somebody opens them", async () => {
  const page = await open(answers((end) => verify(end, [NOTES, FIX])));
  assert.equal(page.closed("Changed after an earlier run was paid (1)").length, 1);
  const [fixDetails, noteDetails] = page.closed("Details");
  assert.match(fixDetails, /the rulebook's own line/);
  assert.match(noteDetails, /before: {"id":9}/);
  assert.match(noteDetails, /Reported/);
  assert.match(page.closed("The exact rule (3.5)")[0], /the spec's rule text/);
});

test("the pay table keeps the wages on screen and names the columns nobody has", async () => {
  const page = await open(answers((end) => verify(end, [])));
  const heads = [...page.container.querySelectorAll("th")].map((h) => h.textContent);
  assert.deepEqual(heads.slice(0, 5), ["Employee", "Regular hours", "Paycheck tips", "Rate", "Wages"]);
  assert.match(page.text(), /Nobody has any this period: overtime hours, solo close, catering premium, marketing hours, marketing cost, travel reimbursement/);
  assert.match(page.closed("Solo-close nights")[0], /1 of 1 paid the \$30/);
});

test("the pay table's open items and flags sit above its figures, and waiting travel links to Reimbursements", async () => {
  const flags = [{ code: "travel.waiting", clause: "§4.6", message: "2 Travel Reimbursement(s) still waiting" }, { code: "other", clause: "x", message: "Another flag" }];
  const page = await open(answers((end) => verify(end, []), sheet({ flags, open_items: [{ code: "o", clause: "x", message: "An open item" }] })));
  assertInOrder(page.text(), ["Fix: An open item", "Check: 2 Travel Reimbursement(s) still waiting", "Check: Another flag", "Regular hours"]);
  const links = [...page.container.querySelectorAll('a[href="/payroll/reimbursements"]')];
  assert.equal(links.length, 1);
  assert.match(links[0].closest("li")!.textContent!, /Travel Reimbursement/);
});

test("the pay table says the wages total leaves salaries out only when somebody is salaried", async () => {
  const hourly = await open(answers((end) => verify(end, [])));
  assert.doesNotMatch(hourly.text(), /leaves their salaries out/);
  await unmount!();
  const salaried = { ...ROW, person: "Test Manager", display: "Manager, Test", salaried: true, hourly_rate: null, wages_cents: null, wages_basis: "salary" };
  const mixed = await open(answers((end) => verify(end, []), sheet({ rows: [ROW, salaried] })));
  assert.match(mixed.text(), /The wages total leaves their salaries out/);
});

test("overtime only a salaried person worked is on screen in the totals, not named as something nobody has", async () => {
  const manager = { ...ROW, person: "Test Manager", display: "Manager, Test", salaried: true, overtime_hours: 4.75, hourly_rate: null, wages_cents: null, wages_basis: "salary" };
  const totals = { hours: 54.75, regular_hours: 50, overtime_hours: 4.75, wages_cents: 15000, tips_cents: 1000, solo_close_cents: 0, travel_cents: 0, premium_cents: 0 };
  const page = await open(answers((end) => verify(end, []), sheet({ rows: [ROW, manager], totals })));
  const heads = [...page.container.querySelectorAll("th")].map((h) => h.textContent);
  const total = [...page.container.querySelectorAll("tfoot td")].map((d) => d.textContent);
  assert.equal(total[heads.indexOf("Overtime hours")], "4.75");
  assert.doesNotMatch(page.text(), /Nobody has any this period:[^.]*overtime/);
});

test("saving a punch fix runs the checks again, and a run with nothing left to fix can be submitted", async () => {
  const punch = { id: 7, employee_id: "p", employee_name: "Test Person", clock_in: "2030-01-03T10:00", clock_out: "2030-01-03T14:00" };
  const missing: CheckGroup = {
    check: "1.1", title: "t", rule: "r",
    findings: [finding({ check: "1.1", key: "1.1:7", summary: "No clock-out", fixNote: "Ask who closed.", fix: { kind: "edit", punch } })],
  };
  let saved: unknown = null;
  const page = await open((url, init) => {
    if (init?.method === "PATCH") {
      saved = [url, JSON.parse(String(init.body))];
      return Response.json({});
    }
    return answers((end) => verify(end, saved ? [] : [missing]))(url, init);
  });
  assert.match(page.text(), /1 left/);
  assert.match(page.text(), /Ask who closed\./);
  await page.click("Fix Test Person's punch");
  await page.click("Save");
  assert.deepEqual(saved, ["/api/time-entries/7", { clock_in_at: "2030-01-03T15:00:00.000Z", clock_out_at: "2030-01-03T19:00:00.000Z" }]);
  assert.doesNotMatch(page.text(), /1 left/);
  assert.equal(page.button("Submit payroll")!.disabled, false);
});

test("a period with no pay table offers to build it, and holds Submit until it is built", async () => {
  const none = { available: true, latest: null, built: null, changedAt: null, builds: 0 };
  const queued = { ...none, latest: { id: 1, window_end: END, status: "queued", requested_at: BUILT_AT } };
  const page = await open((url, init) => (init?.method === "POST" ? Response.json(queued) : answers((end) => verify(end, []), none)(url, init)));
  assert.match(page.text(), /Build the pay table for this period first/);
  assert.equal(page.button("Submit payroll")!.disabled, true);
  await page.click("Build pay table");
  assert.equal(page.button("Building…")!.disabled, true);
  assert.equal(page.button("Submit payroll")!.disabled, true);
});

const submittedRun = (status: string) => ({
  submittalState: "submitted",
  submittal: { submitted_by: "me", submitted_at: BUILT_AT, window_end: END, status },
  flags: [{ key: "f", message: "A flag for the submitter" }],
});

test("Submit warns that it pays people through QuickBooks, then says the Mac is running it", async () => {
  const sent: unknown[] = [];
  const page = await open((url, init) => {
    if (init?.method === "POST") {
      sent.push([url, JSON.parse(String(init.body))]);
      return Response.json({});
    }
    return answers((end) => verify(end, [], sent.length > 0 ? submittedRun("submitted_pending_stage") : {}))(url, init);
  });
  assert.match(page.text(), /Pays everyone in the table above on Wed, Jan 9/);
  await page.click("Submit payroll");
  assert.match(page.text(), /This pays people/);
  await page.click("Not yet");
  assert.deepEqual(sent, []);
  await page.click("Submit payroll");
  await page.click("Submit and pay");
  assert.deepEqual(sent, [["/api/payroll/submit", { window_end: "2030-01-06" }]]);
  assert.match(page.text(), /The office Mac is running it in QuickBooks/);
  assert.match(page.text(), /A flag for the submitter/);
  assert.doesNotMatch(page.text(), /key the pay run/i);
  assert.equal(page.button("Submit payroll"), undefined);
});

test("a refused Submit shows the reason, and the run can still be submitted", async () => {
  const page = await open((url, init) =>
    init?.method === "POST" ? Response.json({ error: "Rebuild the pay table." }, { status: 409 }) : answers((end) => verify(end, []))(url, init),
  );
  await page.click("Submit payroll");
  await page.click("Submit and pay");
  assert.match(page.text(), /Rebuild the pay table\./);
  assert.equal(page.button("Submit payroll")!.disabled, false);
});

test("a submitted run shows the status the submit chain wrote back", async () => {
  const page = await open(answers((end) => verify(end, [], submittedRun("qbo_stopped"))));
  assert.match(page.text(), /The run stopped before the office Mac pressed Submit/);
  assert.doesNotMatch(page.text(), /is running it in QuickBooks/);
});

for (const [what, path] of [["checks", "/api/payroll/verify"], ["pay table", "/api/payroll/sheet"]]) {
  test(`changing the period checks that one, and a late answer about the old one's ${what} is dropped`, async () => {
    let release!: (r: Response) => void;
    const late = new Promise<Response>((r) => (release = r));
    const page = await open((url, init) => (url === `${path}?window_end=${END}` ? late : answers((end) => verify(end, []))(url, init)));
    await page.pick(EARLIER);
    assert.match(page.text(), /Pay date Wed, Dec 26/);
    const before = page.text();
    const old = sheet({ open_items: [{ code: "o", clause: "x", message: "An open item" }] });
    await act(async () => release(Response.json(what === "checks" ? verify(END, [FIX]) : old)));
    assert.equal(page.text(), before);
  });
}

/** Every GET answered as usual; every POST waits until release() is called. */
function heldPost(gets: Answer) {
  let release!: (r: Response) => void;
  const late = new Promise<Response>((r) => (release = r));
  const answer: Answer = (url, init) => (init?.method === "POST" ? late : gets(url, init));
  return { answer, release: (r: Response) => act(async () => release(r)) };
}

test("changing the period while Submit is on its way leaves the page usable", async () => {
  const post = heldPost(answers((end) => verify(end, [])));
  const page = await open(post.answer);
  await page.click("Submit payroll");
  await page.click("Submit and pay");
  await page.pick(EARLIER);
  const before = page.text();
  await post.release(Response.json({}));
  assert.ok(page.button("Check again"));
  assert.equal(page.text(), before);
});

for (const [what, clicks] of [["Submit", ["Submit payroll", "Submit and pay"]], ["Rebuild", ["Rebuild pay table"]]] as const) {
  test(`a ${what} refused after the period was changed says which period it was`, async () => {
    const post = heldPost(answers((end) => verify(end, [])));
    const page = await open(post.answer);
    for (const name of clicks) await page.click(name);
    await page.pick(EARLIER);
    await post.release(Response.json({ error: "The reason it was refused." }, { status: 409 }));
    assert.match(page.text(), /Dec 24 to Jan 6: The reason it was refused\./);
    assert.ok(page.button("Check again"));
  });
}

test("a Submit refused while the next period is still being checked leaves that check running", async () => {
  const usual = answers((end) => verify(end, []));
  const post = heldPost((url, init) => (url === `/api/payroll/verify?window_end=${EARLIER}` ? new Promise<Response>(() => {}) : usual(url, init)));
  const page = await open(post.answer);
  await page.click("Submit payroll");
  await page.click("Submit and pay");
  await page.pick(EARLIER);
  await post.release(Response.json({ error: "Rebuild the pay table." }, { status: 409 }));
  assert.match(page.text(), /Rebuild the pay table\./);
  assert.equal(page.button("Checking…")!.disabled, true);
});

test("a late answer to Rebuild about the old period is dropped", async () => {
  const none = { available: true, latest: null, built: null, changedAt: null, builds: 0 };
  const post = heldPost((url, init) => answers((end) => verify(end, []), url.endsWith(EARLIER) ? none : sheet())(url, init));
  const page = await open(post.answer);
  await page.click("Rebuild pay table");
  await page.pick(EARLIER);
  await post.release(Response.json(sheet()));
  assert.doesNotMatch(page.text(), /Person, Test/);
});

test("an unanswered catering tip asks who is paid, not for a punch", async () => {
  const tip = finding({ status: "needs_ruling", defaultChoice: "staff", defaultPayee: null, candidates: [{ id: "p", name: "Test Payee" }] });
  const page = await open(answers((end) => verify(end, [{ ...FIX, findings: [tip] }], { ready: false })));
  assert.match(page.text(), /Choose who is paid this event's tip/);
  assert.doesNotMatch(page.text(), /Add the punch/);
});

const DEFAULT_PAYEE = { id: "p", name: "Test Payee" };
const OTHER_PAYEE = { id: "q", name: "Other Payee" };
/** An Olo tip that stands on its default, or on the other person once that is recorded. */
const oloTip = (recorded: boolean): CheckGroup => ({
  check: "3.7", title: "t", rule: "r",
  findings: [
    finding({
      check: "3.7", key: "3.7:2030-01-06", status: "needs_ruling", defaultChoice: "staff", defaultPayee: DEFAULT_PAYEE, candidates: [DEFAULT_PAYEE, OTHER_PAYEE],
      effective: recorded ? { choice: "staff", payee: OTHER_PAYEE, source: "recorded" } : { choice: "staff", payee: DEFAULT_PAYEE, source: "default" },
    }),
  ],
});

test("choosing who is paid is recorded and shown, and resetting it puts the default back", async () => {
  let recorded = false;
  let choice: unknown = null;
  const page = await open((url, init) => {
    if (init?.method === "POST") {
      recorded = true;
      choice = [url, JSON.parse(String(init.body))];
      return Response.json({});
    }
    if (init?.method === "DELETE") {
      assert.equal(url, "/api/payroll/rulings?window_end=2030-01-06&check_id=3.7&finding_key=3.7%3A2030-01-06");
      recorded = false;
      return Response.json({});
    }
    return answers((end) => verify(end, [oloTip(recorded)]))(url, init);
  });
  assert.equal(page.button("reset to default"), undefined);
  await page.pick("q");
  assert.deepEqual(choice, ["/api/payroll/rulings", { window_end: "2030-01-06", check_id: "3.7", finding_key: "3.7:2030-01-06", choice: "staff", payee_id: "q" }]);
  await page.click("reset to default");
  assert.equal(page.button("reset to default"), undefined);
  assert.ok(page.button("Check again"));
});

for (const [what, change] of [["choice", (p) => p.pick("p")], ["reset", (p) => p.click("reset to default")]] as [string, (p: Awaited<ReturnType<typeof open>>) => Promise<void>][]) {
  test(`a refused ${what} shows the reason, and the page can still be used`, async () => {
    const page = await open((url, init) =>
      init?.method ? Response.json({ error: "This run is already submitted." }, { status: 409 }) : answers((end) => verify(end, [oloTip(true)]))(url, init),
    );
    await change(page);
    assert.match(page.text(), /This run is already submitted\./);
    assert.equal(page.button("reset to default")!.disabled, false);
  });
}

test("a failed check says so", async () => {
  const page = await open((url, init) =>
    url.startsWith("/api/payroll/verify") ? new Response("", { status: 500 }) : answers(() => null)(url, init),
  );
  assert.match(page.text(), /could not be checked \(500\)/);
  assert.equal(page.button("Submit payroll"), undefined);
});

test("a pay table that cannot be read says so and holds Submit", async () => {
  const page = await open((url, init) =>
    url.startsWith("/api/payroll/sheet") ? new Response("", { status: 500 }) : answers((end) => verify(end, []))(url, init),
  );
  assert.match(page.text(), /Pay table not available yet: it could not be read \(500\)/);
  assert.equal(page.button("Submit payroll")!.disabled, true);
});

test("a database behind the page says what is switched off, and one that is up to date says nothing", async () => {
  const behind = await open(answers((end) => verify(end, [], { migrations: { storeHours: false, rulings: false, submittals: true } })));
  assert.match(behind.text(), /Run migration 24/);
  assert.match(behind.text(), /Run migration 27/);
  await unmount!();
  const current = await open(answers((end) => verify(end, [])));
  assert.doesNotMatch(current.text(), /Run migration/);
});
