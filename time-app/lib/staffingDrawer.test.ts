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
import type { LifecycleStep, LifecycleWithSteps } from "./types.ts";
import type { StaffingView } from "../components/StaffingDrawer.tsx";

const browser = new Window({ url: "http://time.localhost/team" });
for (const key of ["window", "self", "document", "navigator", "localStorage", "Node", "HTMLElement", "Event", "FormData", "getComputedStyle", "MutationObserver"]) {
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
      view: v, records, viewerRole: owner ? "owner" : "manager", roleOptions: ["employee", "manager"],
      roleLabels: { employee: "Employee", manager: "Manager", owner: "Owner" }, nameById: { m1: "Lee Lead" },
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
  const field = (name: string) => container.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  return { container, sent, seen, text, button, click, box, field };
}

test("Add employee sends the form, hourly by default, then shows the checklist it made", async () => {
  const page = await open({ kind: "add" });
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
  assert.match(page.text(), /Riley Test is leaving/); // the record the server answered with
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
  assert.equal(pay.button("Not needed"), undefined);
});

test("a computer step that failed shows why and can be tried again; it is never a tick box", async () => {
  const records = [leaving([step("sign_in_block", { mode: "auto", status: "failed", result: "auth admin down" })])];
  const page = await open(RECORD, { records });
  assert.equal(page.box("sign_in_block"), null);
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

test("the list names what is next for a manager, and opens the checklist", async () => {
  const records = [leaving([step("sign_in_block", { mode: "auto" }), step("slack_deactivate", { label: "Slack deactivated" })])];
  const page = await open({ kind: "list" }, { records });
  assert.match(page.text(), /Leaving 0 of 2\. Next for you: Slack deactivated/);
  await act(async () => page.container.querySelector<HTMLButtonElement>("li button")!.click());
  assert.match(page.text(), /Riley Test is leaving/);
});

test("Escape closes the panel", async () => {
  const page = await open({ kind: "list" });
  const press = new browser.KeyboardEvent("keydown", { key: "Escape" });
  await act(async () => void document.dispatchEvent(press as unknown as Event));
  assert.equal(page.seen.closed, 1);
});
