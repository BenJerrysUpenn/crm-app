// The offboarding/close chain must never act on a Supabase error (#330).
//
// The dangerous case is a swallowed READ error: a steps query that errored and
// came back as `steps: []` would make `closeIfComplete` see
// `[].every(stepFinished) === true` and close an open record as done. A
// swallowed WRITE error is the quieter twin: the step-status update failing
// while the app reports the step finished. And a record with genuinely zero
// steps — the empty open record a failed steps insert leaves behind — must not
// close itself either, for the same `[].every(...)` reason.
//
// These drive the real execute.ts against the stand-in Supabase (see
// testing/fakeSupabase.ts). `missingTables` makes every request to a table
// fail as hosted PostgREST does (a read that errors); `missingColumns` makes a
// write naming the column fail (a write that errors). Each failure must throw —
// the staffing routes wrap none of this in a try/catch, so the throw is the 500
// the ticket asks for — and must leave the record exactly as it was.
//
//   npm test        (node --test; Node runs TypeScript directly)

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import { loadAppModule, startFakeSupabase, DB_NOW, type FakeSupabase } from "../testing/fakeSupabase.ts";
import type { LifecycleStep, LifecycleWithSteps, Profile } from "../types.ts";

const execute = await loadAppModule<typeof import("./execute.ts")>("lib/staffing/execute.ts");

const MANAGER = "00000000-0000-0000-0000-00000000000a";
const actor = { me: { id: MANAGER, role: "owner" } as Profile, origin: "https://finance.withers-ventures.com" };

let db: FakeSupabase;

// A staffing record with no person on it: targetRefusal short-circuits, so no
// profile is needed and the owner guard never runs. The chain under test is
// the same with or without a person.
function lifecycle(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    kind: "offboarding",
    employee_id: null,
    status: "open",
    form: {},
    created_by: MANAGER,
    created_at: DB_NOW,
    updated_at: DB_NOW,
    completed_at: null,
    ...overrides,
  };
}

function step(overrides: Partial<LifecycleStep> & { id: number; key: string }): Record<string, unknown> {
  return {
    lifecycle_id: 1,
    seq: 1,
    mode: "manual",
    status: "pending",
    label: "A step",
    detail: {},
    system: null,
    action: null,
    payload: {},
    claimed_at: null,
    attempts: 0,
    worker_log: null,
    result: null,
    completed_by: null,
    completed_at: null,
    ...overrides,
  };
}

beforeEach(() => {
  db = startFakeSupabase({});
});

test("a failed steps read throws instead of closing the open record", async () => {
  // An open record with two pending steps: plainly not complete.
  db.tables.staff_lifecycle = [lifecycle()];
  db.tables.staff_lifecycle_steps = [
    step({ id: 10, key: "auth_ban", seq: 1, mode: "auto", status: "pending" }),
    step({ id: 11, key: "mark_inactive", seq: 2, mode: "auto", status: "pending" }),
  ];
  // The steps table now errors on every request. loadLifecycle reads the
  // record (fine) then the steps (errors): it must throw, not return [].
  db.missingTables = ["staff_lifecycle_steps"];

  await assert.rejects(execute.runAutoSteps(1, actor), /staffing load steps/);

  // The record was not closed — the whole point of #330.
  assert.equal(db.rows("staff_lifecycle")[0].status, "open");
  assert.equal(db.rows("staff_lifecycle")[0].completed_at, null);
});

test("a failed step write throws and closes nothing", async () => {
  db.tables.staff_lifecycle = [lifecycle()];
  db.tables.staff_lifecycle_steps = [
    step({ id: 10, key: "final_pay", seq: 1, mode: "manual", status: "pending" }),
  ];
  // The write marking the step done fails (a column the write names is
  // refused); the read of the record, which names no columns, still succeeds.
  db.missingColumns = { staff_lifecycle_steps: ["completed_at"] };

  await assert.rejects(
    execute.completeManualStep(1, "final_pay", { note: "paid out" }, actor),
    /staffing update step/,
  );

  // Neither the step nor the record moved.
  assert.equal(db.rows("staff_lifecycle_steps")[0].status, "pending");
  assert.equal(db.rows("staff_lifecycle")[0].status, "open");
});

test("a failed record read throws before any step runs", async () => {
  db.tables.staff_lifecycle = [lifecycle()];
  db.tables.staff_lifecycle_steps = [
    step({ id: 10, key: "mark_inactive", seq: 1, mode: "auto", status: "pending" }),
  ];
  // The record table errors on every request: the first read of the chain.
  // Swallowed, it would read as "no such record" (a 404) instead of a 500.
  db.missingTables = ["staff_lifecycle"];

  await assert.rejects(execute.runAutoSteps(1, actor), /staffing load record/);

  assert.equal(db.rows("staff_lifecycle_steps")[0].status, "pending");
});

test("a failed close write throws instead of reporting the record closed", async () => {
  db.tables.staff_lifecycle = [lifecycle()];
  db.tables.staff_lifecycle_steps = [
    step({ id: 10, key: "auth_ban", seq: 1, mode: "auto", status: "done" }),
    step({ id: 11, key: "final_pay", seq: 2, mode: "manual", status: "pending" }),
  ];
  // Ticking the last step succeeds; the write closing the record is refused.
  db.missingColumns = { staff_lifecycle: ["completed_at"] };

  await assert.rejects(
    execute.completeManualStep(1, "final_pay", { note: "paid out" }, actor),
    /staffing close record/,
  );

  assert.equal(db.rows("staff_lifecycle_steps")[1].status, "done");
  assert.equal(db.rows("staff_lifecycle")[0].status, "open");
});

test("a record with zero steps never auto-closes", async () => {
  // The empty open record a failed steps insert leaves behind.
  db.tables.staff_lifecycle = [lifecycle()];
  db.tables.staff_lifecycle_steps = [];

  const rec = (await execute.runAutoSteps(1, actor)) as LifecycleWithSteps;

  assert.equal(rec.status, "open");
  assert.equal(rec.steps.length, 0);
  assert.equal(db.rows("staff_lifecycle")[0].status, "open");
  assert.equal(db.rows("staff_lifecycle")[0].completed_at, null);
});

test("a record whose every step is finished still closes (happy path intact)", async () => {
  db.tables.staff_lifecycle = [lifecycle()];
  db.tables.staff_lifecycle_steps = [
    step({ id: 10, key: "auth_ban", seq: 1, mode: "auto", status: "done" }),
    step({ id: 11, key: "final_pay", seq: 2, mode: "manual", status: "skipped" }),
  ];

  const rec = (await execute.runAutoSteps(1, actor)) as LifecycleWithSteps;

  assert.equal(rec.status, "done");
  assert.equal(db.rows("staff_lifecycle")[0].status, "done");
  assert.notEqual(db.rows("staff_lifecycle")[0].completed_at, null);
});

test("a record with a step still pending stays open after another step is ticked", async () => {
  // The other half of the close rule: steps exist, but not every one is finished.
  db.tables.staff_lifecycle = [lifecycle()];
  db.tables.staff_lifecycle_steps = [
    step({ id: 10, key: "final_pay", seq: 1, mode: "manual", status: "pending" }),
    step({ id: 11, key: "return_keys", seq: 2, mode: "manual", status: "pending" }),
  ];

  const { rec } = await execute.completeManualStep(1, "final_pay", { note: "paid out" }, actor);

  assert.equal(rec?.status, "open");
  assert.equal(rec?.completed_at, null);
  assert.equal(db.rows("staff_lifecycle")[0].status, "open");
});

test("a failed cancel write throws and leaves the record open", async () => {
  db.tables.staff_lifecycle = [lifecycle()];
  // The write setting the record's status is refused.
  db.missingColumns = { staff_lifecycle: ["completed_at"] };

  await assert.rejects(execute.setLifecycleStatus(1, "cancelled"), /staffing set record status/);

  assert.equal(db.rows("staff_lifecycle")[0].status, "open");
});

test("a failed reopen write throws instead of silently leaving the record closed", async () => {
  // A finished (done) record with one reopenable manual step.
  db.tables.staff_lifecycle = [lifecycle({ status: "done", completed_at: DB_NOW })];
  db.tables.staff_lifecycle_steps = [
    step({ id: 10, key: "final_pay", seq: 1, mode: "manual", status: "done" }),
  ];
  // The step reopen (setStep) names no refused column and succeeds; the write
  // that reopens the record is refused.
  db.missingColumns = { staff_lifecycle: ["completed_at"] };

  await assert.rejects(execute.reopenStep(1, "final_pay"), /staffing reopen record/);

  assert.equal(db.rows("staff_lifecycle")[0].status, "done");
});

// ---------------------------------------------------------------------------
// listLifecycles, the invite employee_id write, and the fob card read (#775)
// ---------------------------------------------------------------------------

const EMPLOYEE = "00000000-0000-0000-0000-00000000000b";
const { createAdminClient } = await loadAppModule<typeof import("../supabase/admin.ts")>(
  "lib/supabase/admin.ts",
);
const admin = () => createAdminClient();

function inviteForm() {
  return {
    email: "new.hire@example.test",
    legal_name: "Pat Placeholder",
    role: "employee",
  };
}

test("a failed records read in listLifecycles throws instead of an empty board", async () => {
  db.tables.staff_lifecycle = [lifecycle()];
  db.missingTables = ["staff_lifecycle"];

  await assert.rejects(execute.listLifecycles(admin()), /staffing list records/);
});

test("a failed steps read in listLifecycles throws instead of steps: []", async () => {
  db.tables.staff_lifecycle = [lifecycle()];
  db.tables.staff_lifecycle_steps = [step({ id: 10, key: "final_pay" })];
  db.missingTables = ["staff_lifecycle_steps"];

  await assert.rejects(execute.listLifecycles(admin()), /staffing list steps/);
});

test("listLifecycles returns each record with its own steps when both reads succeed", async () => {
  db.tables.staff_lifecycle = [lifecycle(), lifecycle({ id: 2, kind: "invite" })];
  db.tables.staff_lifecycle_steps = [
    step({ id: 10, key: "final_pay" }),
    step({ id: 20, key: "fob_assign", lifecycle_id: 2 }),
  ];

  const rows = await execute.listLifecycles(admin());

  const board = Object.fromEntries(rows.map((r) => [r.id, r.steps.map((s) => s.key)]));
  assert.deepEqual(board, { 1: ["final_pay"], 2: ["fob_assign"] });
});

test("a failed employee_id write fails the invite step and records nothing further", async () => {
  db.tables.staff_lifecycle = [lifecycle({ kind: "invite", form: inviteForm() })];
  db.tables.staff_lifecycle_steps = [
    step({ id: 10, key: "withers_time_invite", seq: 1, mode: "auto" }),
    step({ id: 11, key: "fob_assign", seq: 2, mode: "auto" }),
  ];
  // The invite itself succeeds; the write saving the new profile id on the
  // record is refused.
  db.missingColumns = { staff_lifecycle: ["employee_id"] };

  const rec = (await execute.runAutoSteps(1, actor)) as LifecycleWithSteps;

  assert.equal(rec.steps[0].status, "failed");
  assert.match(String(rec.steps[0].result), /staffing save employee id/);
  assert.equal(db.rows("staff_lifecycle")[0].employee_id, null);
  // The chain stopped at the failure: the next step never ran.
  assert.equal(db.rows("staff_lifecycle_steps")[1].status, "pending");
  assert.equal(db.rows("staff_lifecycle")[0].status, "open");
});

test("a failed card read throws and assigns nothing", async () => {
  db.tables.staff_lifecycle = [lifecycle({ kind: "invite", employee_id: EMPLOYEE })];
  db.tables.staff_lifecycle_steps = [step({ id: 10, key: "fob_assign", mode: "manual" })];
  db.tables.staff_cards = [];
  db.missingTables = ["staff_cards"];

  await assert.rejects(
    execute.completeManualStep(1, "fob_assign", { fob_card_id: "CARD-1" }, actor),
    /staffing read card/,
  );

  assert.equal(db.rows("staff_lifecycle_steps")[0].status, "pending");
});

test("a failed card write reports the error and leaves the step pending", async () => {
  db.tables.staff_lifecycle = [lifecycle({ kind: "invite", employee_id: EMPLOYEE })];
  db.tables.staff_lifecycle_steps = [step({ id: 10, key: "fob_assign", mode: "manual" })];
  db.tables.staff_cards = [];
  // The read of the card succeeds; the world moves before the insert reaches
  // the database, which now refuses the column the insert names.
  db.beforeWrite = (table) => {
    if (table === "staff_cards") db.missingColumns = { staff_cards: ["employee_id"] };
  };

  const { error } = await execute.completeManualStep(
    1,
    "fob_assign",
    { fob_card_id: "CARD-1" },
    actor,
  );

  assert.match(String(error), /employee_id/);
  assert.equal(db.rows("staff_lifecycle_steps")[0].status, "pending");
  assert.equal(db.rows("staff_cards").length, 0);
});
