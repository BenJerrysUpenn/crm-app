// The payroll page's order and words (lib/payroll/pageView.ts). Invented people.
//
//   npm test

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  checkWords,
  countFindings,
  dayText,
  pageGroups,
  payTableColumns,
  payrollSteps,
  periodOptions,
  periodText,
  submitWarning,
  submittedView,
} from "./pageView.ts";
import type { CheckGroup, Finding } from "./verify.ts";
import type { PaySheetJson, PaySheetState, SheetRow } from "./paySheet.ts";
import { payWindowEnding } from "./window.ts";

const built = payWindowEnding("2030-01-06");
if (!built.ok) throw new Error("fixture window");
const W = built.window;

function finding(over: Partial<Finding>): Finding {
  return {
    check: "3.5", title: "t", rule: "r", key: "k", status: "auto_resolved", severity: "info", summary: "s", evidence: {},
    ...over,
  };
}
const group = (check: string, findings: Finding[]): CheckGroup => ({ check, title: `title ${check}`, rule: "r", findings });

test("every finding lands in exactly one part, and a fix is never among the notes", () => {
  const groups = [
    group("1.15", [finding({ key: "note" })]),
    group("3.5", [
      finding({ key: "fix", status: "needs_fix" }),
      finding({ key: "nobody", status: "needs_ruling", defaultChoice: "staff", defaultPayee: null }),
      finding({ key: "stands", status: "needs_ruling", defaultChoice: "staff", defaultPayee: { id: "p", name: "Test Payee" } }),
      finding({ key: "note-2" }),
    ]),
  ];
  const parts = pageGroups(groups);
  const keys = (g: CheckGroup[]) => g.flatMap((x) => x.findings.map((f) => f.key));
  assert.deepEqual(keys(parts.fix), ["fix", "nobody"]);
  assert.deepEqual(keys(parts.choices), ["stands"]);
  assert.deepEqual(keys(parts.notes), ["note", "note-2"]);
  assert.equal(countFindings(parts.fix) + countFindings(parts.choices) + countFindings(parts.notes), 5);
});

test("a choice holds the run only while it names nobody to pay", () => {
  const nobody = finding({ check: "3.7", status: "needs_ruling", defaultChoice: "staff", defaultPayee: null });
  assert.equal(countFindings(pageGroups([group("3.7", [nobody])]).fix), 1);
  const skip = finding({ check: "1.9", status: "needs_ruling", defaultChoice: "skip" });
  assert.equal(countFindings(pageGroups([group("1.9", [skip])]).choices), 1);
  assert.equal(countFindings(pageGroups([group("3.7", [{ ...nobody, ruling: {} as Finding["ruling"] }])]).choices), 1);
});

test("a check is named for the part it is in, and an unknown one keeps the rulebook's title", () => {
  const fix = [finding({ status: "needs_fix" })];
  const choice = [finding({ status: "needs_ruling" })];
  assert.equal(checkWords({ check: "3.5", title: "x", findings: fix }, "fix").title, "Catering crew didn't clock in");
  assert.equal(checkWords({ check: "3.5", title: "x", findings: choice }, "choices").title, "Catering tip with no crew");
  // An unanswered choice sits with the fixes and keeps its own words.
  assert.equal(checkWords({ check: "1.9", title: "x", findings: choice }, "fix").title, "Nobody clocked out at closing");
  assert.equal(checkWords({ check: "3.5", title: "x", findings: choice }, "fix").title, "Catering tip with no crew");
  assert.equal(checkWords({ check: "3.7", title: "x", findings: choice }, "fix").title, "Olo tips with no bake shift");
  assert.deepEqual(checkWords({ check: "9.9", title: "New check", findings: [] }, "notes"), { title: "New check", help: "" });
});

test("the 1.1 note sends an open punch with no shift to its fix, and does not say it is paid", () => {
  const { help } = checkWords({ check: "1.1", title: "x", findings: [finding({ check: "1.1" })] }, "notes");
  assert.match(help, /a fix at the top of the page/);
  assert.doesNotMatch(help, /paid/i);
});

test("dates read as days, and the picker offers the running period and earlier ones", () => {
  assert.equal(dayText("2030-01-09"), "Wed, Jan 9");
  assert.equal(periodText(W), "Dec 24 to Jan 6");
  const options = periodOptions("2030-01-06");
  assert.equal(options[0].end, "2030-01-20");
  assert.match(options[0].label, /not over yet/);
  assert.deepEqual(options[1], { end: "2030-01-06", label: "Dec 24 to Jan 6, 2030" });
  assert.equal(options.at(-1)!.end, "2029-07-22");
  // A date off the cycle builds no period to offer.
  assert.deepEqual(periodOptions("2030-01-07"), []);
});

const row = (over: Partial<SheetRow>): SheetRow =>
  ({ salaried: false, hours_owed: 5, overtime_hours: 0, tips_cents: 0, solo_close_cents: 0, premium_cents: 0, travel_cents: 0, ...over }) as SheetRow;

const totals = (overtime_hours: number) => ({ overtime_hours }) as PaySheetJson["totals"];

test("a pay column with a figure in any row is shown, and an empty one is named", () => {
  const { shown, empty } = payTableColumns({ rows: [row({}), row({ travel_cents: 1 })], totals: totals(0) });
  assert.deepEqual(shown.map((c) => c.key), ["regular", "tips", "travel"]);
  assert.deepEqual(empty, ["Overtime hours", "Solo close", "Catering premium", "Marketing hours", "Marketing cost"]);
});

test("overtime only a salaried person worked keeps its column, because the total has it", () => {
  const { shown } = payTableColumns({ rows: [row({ salaried: true, overtime_hours: 4.75 })], totals: totals(4.75) });
  assert.ok(shown.some((c) => c.key === "overtime"));
});

const START = "2030-01-07T15:00:00Z";
function sheet(over: { status?: string; open?: number; changedAt?: string | null; built?: boolean } = {}): PaySheetState {
  const meta = { status: over.status ?? "built", requested_at: START, started_at: START, built_at: START };
  return {
    available: true,
    latest: meta,
    built: over.built === false ? null : { ...meta, status: "built", open_items: over.open ?? 0, sheet: { open_items: [] } },
    changedAt: over.changedAt ?? null,
    builds: 1,
  } as unknown as PaySheetState;
}
const texts = (input: Partial<Parameters<typeof payrollSteps>[0]>) =>
  payrollSteps({ toFix: 0, sheet: sheet(), submitBlocker: null, submitted: false, ...input }).map((s) => `${s.state}: ${s.text}`);

test("the steps say what is left, in order", () => {
  assert.deepEqual(texts({ toFix: 3, sheet: sheet({ built: false }), submitBlocker: "no" }), ["now: 3 left", "waiting: not built yet", "waiting: not yet"]);
  assert.deepEqual(texts({ sheet: null, submitBlocker: "no" }), ["done: done", "now: loading", "waiting: not yet"]);
  assert.deepEqual(texts({ sheet: sheet({ status: "queued" }), submitBlocker: "no" })[1], "now: building");
  assert.deepEqual(texts({ sheet: sheet({ changedAt: "2030-01-07T16:00:00Z" }), submitBlocker: "no" })[1], "now: needs a rebuild");
  assert.deepEqual(texts({ sheet: { available: false, reason: "x" }, submitBlocker: "no" })[1], "now: not built yet");
  assert.deepEqual(texts({}), ["done: done", "now: ready to check", "now: ready"]);
  assert.deepEqual(texts({ submitted: true, toFix: 2 }), ["done: done", "done: done", "done: submitted"]);
});

test("the warning before Submit says it pays people, not to run it twice, and the cutoff", () => {
  const text = submitWarning(W);
  assert.match(text, /pays people/);
  assert.match(text, /pay date Wed, Jan 9/);
  assert.match(text, /Don't run it in QuickBooks as well/);
  assert.match(text, /no run after 8 PM on Tue, Jan 8/);
});

test("after Submit, each status the submit chain writes says who has to act", () => {
  const says = (status: string | null | undefined, tone: string, words: RegExp) => {
    const view = submittedView(status);
    assert.equal(view.tone, tone, String(status));
    assert.match(`${view.title}. ${view.text}`, words);
  };
  says("submitted_pending_stage", "busy", /Don't run it in QuickBooks yourself/);
  says(undefined, "busy", /Don't run it in QuickBooks yourself/);
  says("qbo_previewed", "warn", /Press Submit payroll there/);
  says("qbo_submitted", "ok", /QuickBooks has the payroll.*An email says when they are, or if that stops/);
  says("qbo_paystubs_sent", "ok", /Payroll is done/);
  // The chain also stops when QuickBooks already shows a paycheck, so this never says nobody was paid.
  says("qbo_stopped", "warn", /Paycheck list first.*don't run it again/);
  assert.doesNotMatch(JSON.stringify(submittedView("qbo_stopped")), /anyone was paid|nothing was sent/i);
  says("qbo_outcome_unknown", "warn", /Paycheck list/);
});
