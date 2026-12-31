// The Team page's side panel (components/StaffingDrawer.tsx) as a manager uses
// it, rendered into a DOM (happy-dom): what each form sends, and what a
// checklist lets them tick. The routes behind it are staffingRoutes.test.ts.
//
//   npm test        (node --test; Node runs TypeScript directly)

import { after, afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { Window } from "happy-dom";

import { loadAppModule } from "./testing/fakeSupabase.ts";
import { DEFAULT_SETTINGS } from "./settings.ts";
import type { LifecycleStep, LifecycleWithSteps } from "./types.ts";
import type { StaffingView } from "../components/StaffingDrawer.tsx";

const browser = new Window({ url: "http://time.localhost/team" });
for (const key of ["window", "self", "document", "navigator", "localStorage", "Node", "HTMLElement", "HTMLSelectElement", "Event", "FormData", "getComputedStyle", "MutationObserver"]) {
  Object.defineProperty(globalThis, key, { value: (browser as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
}
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const require = createRequire(import.meta.url);
const React = require("react") as typeof import("react");
const { act } = React as unknown as { act: (fn: () => void | Promise<void>) => Promise<void> };
const { createRoot } = require("react-dom/client") as typeof import("react-dom/client");
const { AppRouterContext } = require("next/dist/shared/lib/app-router-context.shared-runtime") as {
  AppRouterContext: React.Context<unknown>;
};
const { default: StaffingDrawer } = await loadAppModule<{ default: React.ComponentType<Record<string, unknown>> }>(
  "components/StaffingDrawer.tsx",
);

const { default: TeamAdmin } = await loadAppModule<{ default: React.ComponentType<Record<string, unknown>> }>("components/TeamAdmin.tsx");

const realFetch = globalThis.fetch;
let close: () => Promise<void> = async () => {};
afterEach(async () => {
  await close();
  globalThis.fetch = realFetch;
});
after(() => browser.happyDOM.close());

const PERSON = "00000000-0000-0000-0000-0000000000b1";

function step(key: string, over: Partial<LifecycleStep> = {}): LifecycleStep {
  return {
    id: 1, lifecycle_id: 7, key, seq: 1, mode: "manual", status: "pending", label: key, detail: {}, system: null, action: null,
    payload: {}, claimed_at: null, attempts: 0, worker_log: null, result: null, completed_by: null, completed_at: null, ...over,
  };
}
function leaving(steps: LifecycleStep[], over: Partial<LifecycleWithSteps> = {}): LifecycleWithSteps {
  return {
    id: 7, kind: "offboarding", employee_id: PERSON, status: "open", created_by: null, created_at: "", updated_at: "", completed_at: null,
    form: { employee_name: "Riley Test", last_day: "2026-09-30", reason: "Quit", reason_note: null }, steps, ...over,
  };
}

function settingUp(steps: LifecycleStep[], over: Partial<LifecycleWithSteps> = {}): LifecycleWithSteps {
  return leaving(steps, { id: 8, kind: "onboarding", form: { legal_name: "Riley Test" }, ...over });
}

/** Types into a box React controls, or picks an option in one of its selects. */
async function enter(box: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = box.tagName === "SELECT" ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(box, value);
  const event = new browser.Event(box.tagName === "SELECT" ? "change" : "input", { bubbles: true });
  await act(async () => void box.dispatchEvent(event as unknown as Event));
}

/** The panel open on `view`; `sent` collects its requests, each answered by `answer`. */
async function open(
  view: StaffingView,
  { records = [], owner = false, answer }: { records?: LifecycleWithSteps[]; owner?: boolean; answer?: () => Response } = {},
) {
  const sent: { url: string; method: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, method: init.method!, body: JSON.parse(String(init.body)) });
    return (answer ?? (() => Response.json({ ok: true, record: leaving([step("final_pay")]) })))();
  }) as typeof fetch;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const seen: { closed: number } = { closed: 0 };
  function Host() {
    const [v, setV] = React.useState(view);
    return React.createElement(StaffingDrawer, {
      view: v, records, viewerRole: owner ? "owner" : "manager", nameById: { m1: "Lee Lead" },
      onView: setV, onClose: () => void seen.closed++,
    });
  }
  await act(async () =>
    root.render(React.createElement(AppRouterContext.Provider, { value: { refresh() {} } }, React.createElement(Host))),
  );
  close = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  const text = () => container.textContent ?? "";
  const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === label);
  const click = (label: string) => act(async () => button(label)!.click());
  const box = (label: string) => container.querySelector<HTMLInputElement>(`input[type=checkbox][aria-label="${label}"]`)!;
  // Check that one of these is missing with assert.ok(!...): a failed assert.equal prints the whole DOM and runs out of memory.
  const field = (name: string) => container.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  return { container, sent, seen, text, button, click, box, field };
}

test("Add employee sends the form, hourly by default, then shows the checklist it made", async () => {
  const page = await open({ kind: "add" }, { answer: () => Response.json({ ok: true, record: settingUp([step("slack_invite")]) }) });
  page.field("legal_name").value = "Riley Test";
  page.field("email").value = "riley@example.test";
  page.field("amount").value = "16";
  await page.click("Add employee");
  assert.equal(page.sent[0].url, "/api/staffing");
  const { kind, legal_name, email, pay_type, pay_rate, annual_salary } = page.sent[0].body;
  assert.deepEqual(
    [kind, legal_name, email, pay_type, pay_rate, annual_salary],
    ["onboarding", "Riley Test", "riley@example.test", "hourly", "16", undefined],
  );
  assert.match(page.text(), /Setting up Riley Test/); // the record the server answered with
  assert.ok(page.box("slack_invite"));
});

test("an owner who picks Salary sends the amount as a yearly salary, not an hourly rate", async () => {
  const page = await open({ kind: "add" }, { owner: true });
  await enter(page.container.querySelector<HTMLOptionElement>('option[value="salaried"]')!.closest("select")!, "salaried");
  assert.match(page.text(), /Dollars a year/);
  page.field("legal_name").value = "Riley Test";
  page.field("email").value = "riley@example.test";
  page.field("amount").value = "50000";
  await page.click("Add employee");
  const { pay_type, pay_rate, annual_salary } = page.sent[0].body;
  assert.deepEqual([pay_type, pay_rate, annual_salary], ["salaried", undefined, "50000"]);
});

test("only the name and email are required, and nothing asks for payroll identity details", async () => {
  const { container } = await open({ kind: "add" });
  const inputs = [...container.querySelectorAll<HTMLInputElement>("input, select")];
  assert.deepEqual(inputs.filter((i) => i.required).map((i) => i.name), ["legal_name", "email"]);
  assert.doesNotMatch(inputs.map((i) => i.name).join(" "), /ssn|social|birth|dob|address|bank|routing/i);
});

test("a salary is for owners: a manager's choice is disabled", async () => {
  const salary = (c: Element) => c.querySelector<HTMLOptionElement>('option[value="salaried"]')!.disabled;
  assert.equal(salary((await open({ kind: "add" })).container), true);
  await close();
  assert.equal(salary((await open({ kind: "add" }, { owner: true })).container), false);
});

test("a refused form keeps what was typed and says why", async () => {
  const page = await open({ kind: "add" }, { answer: () => Response.json({ error: "Valid email required." }, { status: 400 }) });
  page.field("legal_name").value = "Riley Test";
  page.field("email").value = "riley@example.test";
  await page.click("Add employee");
  assert.match(page.text(), /Valid email required\./);
  assert.equal(page.field("legal_name").value, "Riley Test");
});

test("Offboard sends the last day, the reason and when to block", async () => {
  const page = await open({ kind: "offboard", employee: { id: PERSON, name: "Riley Test" } });
  page.field("last_day").value = "2026-09-30";
  page.field("block_when").value = "now";
  await page.click("Start offboarding");
  assert.deepEqual(page.sent[0].body, {
    kind: "offboarding", employee_id: PERSON, last_day: "2026-09-30", reason: "Quit", reason_note: "", block_when: "now",
  });
});

const RECORD: StaffingView = { kind: "record", id: 7 };

test("QuickBooks stays locked until final pay is done, and ticking final pay sends it", async () => {
  const records = [leaving([step("final_pay", { label: "Final pay submitted" }), step("qbo_terminate", { payload: { after: ["final_pay"] } })])];
  const page = await open(RECORD, { records });
  assert.equal(page.box("qbo_terminate").disabled, true);
  assert.match(page.text(), /After: Final pay submitted\./);
  await act(async () => page.box("Final pay submitted").click());
  assert.deepEqual([page.sent[0].method, page.sent[0].url], ["PATCH", "/api/staffing/7/steps/final_pay"]);
});

test("a step can be marked not needed, except final pay", async () => {
  const slack = await open(RECORD, { records: [leaving([step("slack_deactivate")])] });
  await slack.click("Note or skip");
  await slack.click("Not needed");
  assert.equal(slack.sent[0].body.skipped, true);
  await close();
  const pay = await open(RECORD, { records: [leaving([step("final_pay")])] });
  await pay.click("Note");
  assert.ok(!pay.button("Not needed"));
});

test("the note and the QuickBooks id typed on a step are sent when it is ticked", async () => {
  const page = await open({ kind: "record", id: 8 }, { records: [settingUp([step("qbo_create_employee")])] });
  await enter(page.container.querySelector<HTMLInputElement>('[aria-label="QuickBooks employee id"]')!, "77");
  await page.click("Note or skip");
  await enter(page.container.querySelector<HTMLInputElement>('[aria-label="Note for qbo_create_employee"]')!, "paid weekly before");
  await act(async () => page.box("qbo_create_employee").click());
  assert.deepEqual(page.sent[0].body, { note: "paid weekly before", qbo_employee_id: "77" });
});

test("a computer step that failed shows why and can be tried again; it is never a tick box", async () => {
  const records = [leaving([step("sign_in_block", { mode: "auto", status: "failed", result: "auth admin down" })])];
  const page = await open(RECORD, { records });
  assert.ok(!page.box("sign_in_block"));
  assert.match(page.text(), /Didn't work: auth admin down/);
  await page.click("Try again");
  assert.equal(page.sent[0].url, "/api/staffing/7/run");
});

test("a held block says they can still sign in, and Block now lets it go", async () => {
  const page = await open(RECORD, { records: [leaving([step("sign_in_block", { mode: "auto", payload: { hold: true } })])] });
  assert.match(page.text(), /They can still sign in/);
  await page.click("Block now");
  assert.deepEqual(page.sent[0].body, { release: "sign_in_block" });
});

test("a refused Block now shows why, and the button is still there", async () => {
  const page = await open(RECORD, {
    records: [leaving([step("sign_in_block", { mode: "auto", payload: { hold: true } })])],
    answer: () => Response.json({ error: "Only an owner can do that." }, { status: 400 }),
  });
  await page.click("Block now");
  assert.match(page.text(), /Only an owner can do that\./);
  assert.ok(page.button("Block now"));
});

test("a finished step says who did it, and unticking asks first", async () => {
  const records = [leaving([step("slack_deactivate", { status: "done", completed_by: "m1" }), step("final_pay")])];
  const page = await open(RECORD, { records });
  assert.match(page.text(), /Done, Lee Lead/);
  let answer = false;
  window.confirm = () => answer;
  await act(async () => page.box("slack_deactivate").click());
  assert.equal(page.sent.length, 0);
  answer = true;
  await act(async () => page.box("slack_deactivate").click());
  assert.deepEqual(page.sent[0].body, { reopen: true });
});

test("stopping an offboarding after the block warns that the sign-in stays blocked", async () => {
  const records = [leaving([step("sign_in_block", { mode: "auto", status: "done" }), step("final_pay")])];
  const page = await open(RECORD, { records });
  let asked = "";
  window.confirm = (m) => ((asked = m ?? ""), true);
  await page.click("Stop offboarding");
  assert.match(asked, /sign-in stays blocked/);
  assert.deepEqual(page.sent[0].body, { status: "cancelled" });
});

test("a stopped checklist cannot be ticked until it is reopened", async () => {
  const page = await open(RECORD, { records: [leaving([step("slack_deactivate")], { status: "cancelled" })] });
  assert.equal(page.box("slack_deactivate").disabled, true);
  assert.ok(!page.button("Stop offboarding"));
  await page.click("Reopen");
  assert.deepEqual([page.sent[0].url, page.sent[0].body], ["/api/staffing/7", { status: "open" }]);
});

test("the list names what is next for a manager, and opens the checklist", async () => {
  const records = [
    leaving([
      step("sign_in_block", { mode: "auto" }),
      step("qbo_terminate", { payload: { after: ["final_pay"] } }), // not yet: it waits for final pay
      step("slack_deactivate", { label: "Slack deactivated" }),
      step("final_pay"),
    ]),
  ];
  const page = await open({ kind: "list" }, { records });
  assert.match(page.text(), /Leaving 0 of 4\. Next for you: Slack deactivated/);
  await act(async () => page.container.querySelector<HTMLButtonElement>("li button")!.click());
  assert.match(page.text(), /Riley Test is leaving/);
});

test("Escape closes the panel", async () => {
  const page = await open({ kind: "list" });
  const press = new browser.KeyboardEvent("keydown", { key: "Escape" });
  await act(async () => void document.dispatchEvent(press as unknown as Event));
  assert.equal(page.seen.closed, 1);
});

// ---- the Team page's ways in ---------------------------------------------------------

/** The whole Team page for `people`, as a manager sees it. */
async function teamPage(people: Record<string, unknown>[], staffing: LifecycleWithSteps[]) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      React.createElement(
        AppRouterContext.Provider,
        { value: { refresh() {} } },
        React.createElement(TeamAdmin, {
          viewerRole: "manager", staffing, employees: people, locations: [], emailById: {}, settings: DEFAULT_SETTINGS, shiftTypes: [],
          reminders: [], employeeCount: people.length, storeHours: [], storeExceptions: [], storeHoursReady: true, holidays: [],
        }),
      ),
    ),
  );
  close = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === label);
  return {
    button,
    click: (label: string) => act(async () => button(label)!.click()),
    panel: () => container.querySelector('[role="dialog"]')?.getAttribute("aria-label"),
  };
}
const RILEY = { id: PERSON, full_name: "Riley Test", role: "employee", active: true, archived_at: null };
const OWNER = { ...RILEY, id: "00000000-0000-0000-0000-0000000000b2", full_name: "Olive Owner", role: "owner" };

test("+ Add employee and a row's Offboard each open the panel, and Close puts it away", async () => {
  const page = await teamPage([RILEY], []);
  assert.equal(page.panel(), undefined);
  await page.click("+ Add employee");
  assert.equal(page.panel(), "Add employee");
  await page.click("Close");
  assert.equal(page.panel(), undefined);
  await page.click("Offboard");
  assert.equal(page.panel(), "Offboard Riley Test");
});

test("In progress counts only the open checklists, and a person's row opens theirs", async () => {
  const finished = leaving([step("final_pay", { status: "done" })], { id: 6, status: "done", employee_id: null });
  const page = await teamPage([RILEY], [leaving([step("final_pay"), step("papers", { status: "skipped" })]), finished]);
  assert.ok(page.button("In progress1"));
  assert.ok(!page.button("Offboard"));
  await page.click("Leaving 1 of 2");
  assert.equal(page.panel(), "Riley Test is leaving");
});

test("someone whose setup is unfinished can still be offboarded from their row", async () => {
  const setup = leaving([step("slack_invite")], { kind: "onboarding" });
  const page = await teamPage([RILEY], [setup]);
  assert.ok(page.button("Setup 0 of 1"));
  await page.click("Offboard");
  assert.equal(page.panel(), "Offboard Riley Test");
});

test("a manager is not offered Offboard on an owner", async () => {
  const page = await teamPage([OWNER], []);
  assert.equal(page.button("Offboard")!.disabled, true);
});
