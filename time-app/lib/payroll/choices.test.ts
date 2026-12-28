// Unit tests for per-case choices and the run submittal (bj-finance #519,
// ruled 2026-09-22).   npm test
import { test } from "node:test";
import assert from "node:assert/strict";

import { retiredChoice, submittalBlocker, submittalSnapshot, paysSubmitter, validateChoice } from "./choices.ts";
import type { Finding } from "./verify.ts";
import { payWindowEnding, type PayWindow } from "./window.ts";

const WINDOW: PayWindow = (() => {
  const r = payWindowEnding("2026-09-20");
  if (!r.ok) throw new Error(r.error);
  return r.window;
})();
/** A day after WINDOW has ended. */
const AFTER = "2026-09-22";

const MGR = { id: "m", role: "manager", active: true };
const STAFF = { id: "s", role: "employee", active: true };

test("skip names nobody; naming somebody on a skip is refused", () => {
  assert.equal(validateChoice("1.9", "skip", null, null), null);
  assert.match(validateChoice("1.9", "skip", "m", MGR)!, /pays nobody/);
});

test("1.4 and 1.5 take no choice at all: the punch is corrected instead (ruling D)", () => {
  assert.match(validateChoice("1.5", "as_punched", null, null)!, /Correct the punch on the Timesheets page/);
  assert.match(validateChoice("1.4", "void", null, null)!, /no default and no choice/);
});

test("a paying choice must name an active person", () => {
  assert.match(validateChoice("3.5", "staff", null, null)!, /Pick the person/);
  assert.match(validateChoice("3.5", "staff", "x", null)!, /not an active team member/);
  assert.match(validateChoice("3.7", "staff", "s", { ...STAFF, active: false })!, /not an active/);
  assert.equal(validateChoice("3.7", "staff", "s", STAFF), null);
  assert.equal(validateChoice("1.9", "scheduled_closer", "s", STAFF), null);
});

test("pay unpunched manager must name a manager", () => {
  assert.match(validateChoice("1.9", "unpunched_manager", "s", STAFF)!, /Pick a manager/);
  assert.equal(validateChoice("1.9", "unpunched_manager", "m", MGR), null);
});

test("pay unpunched manager accepts an owner on the roster, as it does a manager (migration 42)", () => {
  assert.equal(validateChoice("1.9", "unpunched_manager", "o", { id: "o", role: "owner", active: true }), null);
});

test("unknown checks and choices are refused", () => {
  assert.match(validateChoice("1.1", "void", null, null)!, /decided by rule/);
  assert.match(validateChoice("", "void", null, null)!, /That check/);
  assert.match(validateChoice("1.9", "early_close", null, null)!, /not one of the options/);
  assert.match(validateChoice("1.9", "", null, null)!, /That choice/);
});

function f(over: Partial<Finding>): Finding {
  return {
    check: "3.5",
    title: "",
    rule: "",
    key: "3.5:deal:1",
    status: "needs_ruling",
    severity: "warn",
    summary: "",
    evidence: {},
    ...over,
  };
}

test("the snapshot records every case's effective choice, defaults included", () => {
  const snap = submittalSnapshot([
    f({ effective: { choice: "staff", payee: { id: "s", name: "Pat" }, source: "default" } }),
    f({ check: "1.5", key: "1.5:punch:9", ruling: { check_id: "1.5", finding_key: "1.5:punch:9", choice: "as_punched" } }),
    f({ check: "1.1", key: "1.1:punch:3", status: "needs_fix" }),
  ]);
  assert.deepEqual(snap, [
    { key: "3.5:deal:1", check: "3.5", choice: "staff", payee_id: "s", payee_name: "Pat", source: "default" },
    { key: "1.5:punch:9", check: "1.5", choice: "as_punched", payee_id: null, payee_name: null, source: "recorded" },
  ]);
});

test("an unanswered no-default case snapshots as empty rather than guessed", () => {
  const [entry] = submittalSnapshot([f({ check: "1.4", key: "1.4:punch:2" })]);
  assert.equal(entry.choice, "");
});

test("submittal is blocked by a missing table, a fix, or an unanswered case, and nothing else", () => {
  const counts = { total: 0, autoResolved: 0, needsRuling: 0, ruled: 0, defaulted: 0, needsFix: 0 };
  const base = { ready: true, counts, window: WINDOW, submittal: null };
  assert.match(submittalBlocker(base, false, AFTER)!, /migration 27/);
  assert.match(submittalBlocker({ ...base, ready: false, counts: { ...counts, needsFix: 2 } }, true, AFTER)!, /Fix the 2 items/);
  assert.match(submittalBlocker({ ...base, ready: false }, true, AFTER)!, /still need a choice: their default names nobody/);
  assert.equal(submittalBlocker(base, true, AFTER), null);
});

test("submittal is only available after the pay period has ended", () => {
  const counts = { total: 0, autoResolved: 0, needsRuling: 0, ruled: 0, defaulted: 0, needsFix: 0 };
  const base = { ready: true, counts, window: WINDOW, submittal: null };
  // On the period's own Sunday it has not ended.
  assert.equal(
    submittalBlocker(base, true, "2026-09-20"),
    "The pay period ends 2026-09-20. It can be submitted from 2026-09-21.",
  );
  assert.match(submittalBlocker(base, true, "2026-09-14")!, /can be submitted from 2026-09-21/);
  assert.equal(submittalBlocker(base, true, "2026-09-21"), null);
});

test("submittal is final: a submitted run, or one sharing days with a submitted run, cannot be submitted", () => {
  const counts = { total: 0, autoResolved: 0, needsRuling: 0, ruled: 0, defaulted: 0, needsFix: 0 };
  const base = { ready: true, counts, window: WINDOW, submittal: null };
  const given = { submitted_by: "m", submitted_at: "2026-09-21T16:00:00Z" };
  assert.equal(submittalBlocker({ ...base, submittal: given }, true, AFTER), "This pay run is already submitted. Submittal is final.");
  assert.match(
    submittalBlocker(base, true, AFTER, [{ window_end: "2026-09-13" }])!,
    /run ending 2026-09-13 is already submitted and shares days/,
  );
  assert.equal(submittalBlocker(base, true, AFTER, [{ window_end: undefined }]), null);
});

test("a 1.4 or 1.5 punch blocks submittal and is named in the reason (ruling D)", () => {
  const counts = { total: 2, autoResolved: 0, needsRuling: 0, ruled: 0, defaulted: 0, needsFix: 2 };
  const runaway = f({
    check: "1.4",
    key: "1.4:punch:7",
    status: "needs_fix",
    evidence: { employee_name: "Tester, Jamie", date: "2026-09-10", punch_ids: [7] },
  });
  const short = f({
    check: "1.5",
    key: "1.5:punch:8",
    status: "needs_fix",
    evidence: { employee_name: "Bravo, Casey", date: "2026-09-18", punch_ids: [8] },
  });
  const base = { ready: false, counts, window: WINDOW, submittal: null };
  assert.equal(
    submittalBlocker({ ...base, findings: [runaway, short] }, true, AFTER),
    "Correct these 2 punches on the Timesheets page first. They have no default (ruled 2026-09-22): " +
      "1.4 runaway, no shift: Tester, Jamie 2026-09-10 (punch 7); 1.5 short punch: Bravo, Casey 2026-09-18 (punch 8).",
  );
  const bare = f({ check: "1.5", key: "1.5:punch:9", status: "needs_fix", evidence: {} });
  assert.match(
    submittalBlocker({ ...base, findings: [bare] }, true, AFTER)!,
    /^Correct this punch on the Timesheets page first\. .*1\.5 short punch: someone\.$/,
  );
});

test("an open punch with no shift blocks submittal and says it is open (ruled 2026-09-27)", () => {
  const counts = { total: 1, autoResolved: 0, needsRuling: 0, ruled: 0, defaulted: 0, needsFix: 1 };
  const open = f({
    check: "1.4",
    key: "1.4:punch:12",
    status: "needs_fix",
    evidence: { employee_name: "Sample, Drew", date: "2026-09-15", punch_ids: [12], open: true },
  });
  assert.equal(
    submittalBlocker({ ready: false, counts, window: WINDOW, submittal: null, findings: [open] }, true, AFTER),
    "Correct this punch on the Timesheets page first. They have no default (ruled 2026-09-22): " +
      "1.4 open punch, no shift: Sample, Drew 2026-09-15 (punch 12).",
  );
});

test("submitting would pay you: crewless and Olo cases only", () => {
  const mine = f({ effective: { choice: "staff", payee: { id: "me", name: "Me" }, source: "default" } });
  const olo = f({ check: "3.7", key: "3.7:olo:x", effective: { choice: "staff", payee: { id: "me", name: "Me" }, source: "recorded" } });
  const night = f({ check: "1.9", key: "1.9:d", effective: { choice: "unpunched_manager", payee: { id: "me", name: "Me" }, source: "recorded" } });
  const theirs = f({ effective: { choice: "staff", payee: { id: "them", name: "Them" }, source: "default" } });
  assert.deepEqual(paysSubmitter([mine, olo, night, theirs], "me"), [mine, olo]);
});

test("from 2026-10-19 a 3.7 choice is still refused, and says the Olo tips go to the staff who make the cakes (ruled 2026-11-02, 2026-12-02)", () => {
  const after = payWindowEnding("2026-11-01");
  const before = payWindowEnding("2026-10-18");
  if (!after.ok || !before.ok) throw new Error("window");
  assert.match(retiredChoice("3.7", after.window)!, /^From 2026-10-19 Olo tips go to the staff who make the cakes, whether or not a bake shift was worked/);
  assert.match(retiredChoice("3.7", after.window)!, /nothing to pick/);
  assert.match(retiredChoice("3.7", after.window)!, /put the one that was on the schedule/);
  assert.doesNotMatch(retiredChoice("3.7", after.window)!, /split/);
  assert.match(retiredChoice("3.7", before.window)!, /Pastry Opener punch/);
  assert.match(retiredChoice("3.5", after.window)!, /punch/);
  assert.match(retiredChoice("1.9", after.window)!, /punches/);
});

test("from 2026-10-05 the solo-close dropdown, the crewless-tip picker and the stranded-Olo picker take no choice (ruled 2026-10-05)", () => {
  const after = payWindowEnding("2026-10-18");
  const before = payWindowEnding("2026-10-04");
  if (!after.ok || !before.ok) throw new Error("window");
  assert.match(retiredChoice("1.9", after.window)!, /punches/);
  assert.match(retiredChoice("3.5", after.window)!, /punch/);
  assert.match(retiredChoice("3.7", after.window)!, /Pastry Opener punch/);
  assert.equal(retiredChoice("3.7", before.window), null, "before the cutover stranded Olo tips still go to a picker");
  assert.equal(retiredChoice("1.9", before.window), null);
  assert.equal(retiredChoice("3.5", before.window), null);
  assert.equal(retiredChoice("1.9", WINDOW), null);
});
