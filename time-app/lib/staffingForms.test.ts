// The Team page's staffing forms, before anything touches the database: what
// an invite, re-invite or offboarding body parses to (lib/staffing/forms.ts)
// and which checklist each produces, in what order, done by whom
// (lib/staffing/catalogue.ts). docs/staffing.md is the spec.
//
//   npm test        (node --test; Node runs TypeScript directly)

import { test } from "node:test";
import assert from "node:assert/strict";

import { loadAppModule } from "./testing/fakeSupabase.ts";
import type * as Forms from "./staffing/forms.ts";
import type * as Catalogue from "./staffing/catalogue.ts";

// Loaded through the app's resolver: these modules import "@/lib/types".
const { parseInvite, parseOffboarding } = await loadAppModule<typeof Forms>("lib/staffing/forms.ts");
const { endOfWorkday, inviteSteps, offboardingSteps, stepWait } = await loadAppModule<typeof Catalogue>("lib/staffing/catalogue.ts");

const PERSON = "00000000-0000-0000-0000-0000000000b1";

function invite(body: Record<string, unknown>, existing: { id: string; email: string | null } | null = null) {
  const p = parseInvite(body, existing);
  if (!p.ok) throw new Error(`expected a form, got: ${p.error}`);
  return p.form;
}
function offboard(body: Record<string, unknown>, who: { email?: string; role?: "employee" | "manager" } = {}) {
  const p = parseOffboarding(body, { name: "Riley Test", email: "riley@example.test", role: "employee", ...who });
  if (!p.ok) throw new Error(`expected a form, got: ${p.error}`);
  return p.form;
}
const keys = (steps: { key: string }[]) => steps.map((s) => s.key);

// ---- the invite form ----------------------------------------------------------

test("an invite needs a real name, not an email in the name box", () => {
  for (const legal_name of ["", "   ", "riley@example.test"]) {
    const p = parseInvite({ legal_name, email: "riley@example.test" }, null);
    assert.deepEqual(p, { ok: false, error: "Full name required (not an email)." });
  }
});

test("an invite needs an email; the address is trimmed and lower-cased", () => {
  assert.deepEqual(parseInvite({ legal_name: "Riley Test", email: "riley" }, null), {
    ok: false,
    error: "Valid email required.",
  });
  assert.equal(invite({ legal_name: "Riley Test", email: "  Riley@Example.TEST " }).email, "riley@example.test");
});

test("a re-invite with no email typed goes to the person's login email", () => {
  const f = invite({ legal_name: "Riley Test" }, { id: PERSON, email: "Riley@Example.test" });
  assert.equal(f.email, "riley@example.test");
  assert.equal(f.employee_id, PERSON);
});

test("a negative pay rate is refused; a typed rate arrives as a number", () => {
  assert.deepEqual(parseInvite({ legal_name: "Riley Test", email: "r@example.test", pay_rate: -1 }, null), {
    ok: false,
    error: "Pay rate cannot be negative.",
  });
  assert.equal(invite({ legal_name: "Riley Test", email: "r@example.test", pay_rate: "16.25" }).pay_rate, 16.25);
  assert.equal(invite({ legal_name: "Riley Test", email: "r@example.test", pay_rate: "" }).pay_rate, null);
});

// The form keeps any real role; whether the person submitting it may give
// that role is the route's question (canAssignRole), tested in staffingRoutes.
test("a known role is kept as asked; anything unrecognised invites an employee", () => {
  assert.equal(invite({ legal_name: "Riley Test", email: "r@example.test", role: "manager" }).role, "manager");
  assert.equal(invite({ legal_name: "Riley Test", email: "r@example.test", role: "owner" }).role, "owner");
  assert.equal(invite({ legal_name: "Riley Test", email: "r@example.test", role: "boss" }).role, "employee");
});

test("pay is an hourly rate or a yearly salary, never both", () => {
  const base = { legal_name: "Riley Test", email: "r@example.test" };
  const salaried = invite({ ...base, pay_type: "salaried", annual_salary: "50000", pay_rate: "16" });
  assert.deepEqual([salaried.pay_type, salaried.annual_salary, salaried.pay_rate], ["salaried", 50000, null]);
  assert.deepEqual(parseInvite({ ...base, pay_type: "hourly", annual_salary: 50000 }, null), {
    ok: false,
    error: "Set pay to Salary to enter a yearly amount.",
  });
  assert.deepEqual(parseInvite({ ...base, pay_type: "salaried", annual_salary: 0 }, null), {
    ok: false,
    error: "Salary must be more than zero.",
  });
  assert.equal(parseInvite({ ...base, pay_type: "weekly" }, null).ok, false);
});

test("a start date that is not a real YYYY-MM-DD day is dropped rather than stored", () => {
  assert.equal(invite({ legal_name: "Riley Test", email: "r@example.test", start_date: "2026-09-01" }).start_date, "2026-09-01");
  assert.equal(invite({ legal_name: "Riley Test", email: "r@example.test", start_date: "9/1/2026" }).start_date, null);
  assert.equal(invite({ legal_name: "Riley Test", email: "r@example.test", start_date: "2026-02-30" }).start_date, null);
});

test("no systems list means every system; unknown system names are ignored", () => {
  assert.deepEqual(invite({ legal_name: "Riley Test", email: "r@example.test" }).systems, [
    "square",
    "slack",
    "qbo",
    "google",
  ]);
  assert.deepEqual(
    invite({ legal_name: "Riley Test", email: "r@example.test", systems: ["slack", "workday", 7] }).systems,
    ["slack"],
  );
  assert.deepEqual(invite({ legal_name: "Riley Test", email: "r@example.test", systems: [] }).systems, []);
});

// ---- the offboarding form -----------------------------------------------------

test("an offboarding names an existing person, a last day and a reason", () => {
  const ok = { employee_id: PERSON, last_day: "2026-09-30", reason: "Quit" };
  const who = { name: "Riley Test", email: null, role: "employee" as const };
  assert.deepEqual(parseOffboarding({ ...ok, employee_id: "riley" }, who), { ok: false, error: "Pick the person." });
  assert.deepEqual(parseOffboarding(ok, null), { ok: false, error: "No such team member." });
  assert.deepEqual(parseOffboarding({ ...ok, last_day: "Friday" }, who), {
    ok: false,
    error: "Last day required (YYYY-MM-DD).",
  });
  assert.deepEqual(parseOffboarding({ ...ok, last_day: "2026-13-45" }, who), {
    ok: false,
    error: "Last day required (YYYY-MM-DD).",
  });
  assert.deepEqual(parseOffboarding({ ...ok, reason: " " }, who), { ok: false, error: "Reason required." });
});

test("an offboarding keeps the note typed about the reason; a blank one is no note", () => {
  const ok = { employee_id: PERSON, last_day: "2026-09-30", reason: "Other" };
  assert.equal(offboard({ ...ok, reason_note: " moving away " }).reason_note, "moving away");
  assert.equal(offboard({ ...ok, reason_note: " " }).reason_note, null);
});

// ---- the invite checklist -------------------------------------------------------

test("a re-invite limited to no other system is the Withers Time link alone, done by the app", () => {
  const steps = inviteSteps(invite({ legal_name: "Riley Test", email: "r@example.test", systems: [] }), "reinvite");
  assert.deepEqual(keys(steps), ["withers_time_invite"]);
  assert.equal(steps[0].mode, "auto");
});

test("adding an employee: the account, QuickBooks and Square, then what a manager does by hand", () => {
  const steps = inviteSteps(invite({ legal_name: "Riley Test", email: "r@example.test" }), "onboarding");
  assert.deepEqual(
    steps.map((s) => [s.key, s.mode]),
    [
      ["withers_time_invite", "auto"],
      ["qbo_create_employee", "worker"],
      ["qbo_invite_workforce", "worker"],
      ["square_invite", "worker"],
      ["slack_invite", "manual"],
      ["google_group_add", "manual"],
      ["yolink_share", "manual"],
      ["workforce_completed", "manual"],
    ],
  );
});

test("a manager also gets a Google account, #managers-chat and the General Manager permissions", () => {
  const steps = (role: string) => inviteSteps(invite({ legal_name: "Riley Test", email: "r@example.test", role }), "onboarding");
  const text = (role: string, key: string) => steps(role).find((s) => s.key === key)?.detail.lines?.join(" ") ?? "";
  assert.ok(keys(steps("manager")).includes("google_account_add"));
  assert.equal(keys(steps("employee")).includes("google_account_add"), false);
  const again = inviteSteps(invite({ legal_name: "Riley Test", email: "r@example.test", role: "manager" }), "reinvite");
  assert.equal(keys(again).includes("google_account_add"), false); // they have one already
  assert.match(text("manager", "slack_invite"), /#all-staff-updates, #attendance-chat, #managers-chat/);
  assert.doesNotMatch(text("employee", "slack_invite"), /#managers-chat/);
  assert.match(text("manager", "square_invite"), /General Manager/);
  assert.match(text("employee", "square_invite"), /Shift Leader/);
});

test("the QuickBooks step spells out the pay from the form", () => {
  const pay = (body: Record<string, unknown>) =>
    inviteSteps(invite({ legal_name: "Riley Test", email: "r@example.test", ...body }), "onboarding")
      .find((s) => s.key === "qbo_create_employee")!.detail.lines![1];
  assert.match(pay({ pay_type: "hourly", pay_rate: 16.5 }), /\$16\.50 an hour/);
  assert.match(pay({ pay_type: "salaried", annual_salary: 50000 }), /\$50,000\.00 a year/);
  assert.match(pay({ start_date: "2026-09-01" }), /, pay not entered on the form,/);
});

test("the QuickBooks step warns that editing an employee mid-run wipes keyed Solo close cells", () => {
  const record = inviteSteps(invite({ legal_name: "Riley Test", email: "r@example.test" }), "onboarding")
    .find((s) => s.key === "qbo_create_employee")!;
  assert.match(record.detail.lines!.join(" "), /mid-run wipes the Solo close cells/);
});

test("a salary adds a step that records it once the account exists", () => {
  const steps = inviteSteps(
    invite({ legal_name: "Riley Test", email: "r@example.test", pay_type: "salaried", annual_salary: 50000, systems: [] }),
    "onboarding",
  );
  assert.deepEqual(keys(steps), ["withers_time_invite", "salary_record", "yolink_share"]);
  assert.deepEqual(steps[1].payload, { after: ["withers_time_invite"] });
});

test("the Workforce invite waits for the QuickBooks record, Workforce finished waits for the invite, and no worker payload carries SSN, DOB, address or bank", () => {
  const steps = inviteSteps(
    invite({ legal_name: "Riley Test", email: "r@example.test", pay_rate: 16, start_date: "2026-09-01" }),
    "onboarding",
  );
  const workforce = steps.find((s) => s.key === "qbo_invite_workforce")!;
  assert.deepEqual(workforce.payload?.after, ["qbo_create_employee"]);
  assert.deepEqual(steps.find((s) => s.key === "workforce_completed")!.payload?.after, ["qbo_invite_workforce"]);
  const record = steps.find((s) => s.key === "qbo_create_employee")!;
  assert.equal(record.payload?.pay_rate, 16);
  assert.equal(record.payload?.hire_date, "2026-09-01");
  const sensitive = /ssn|birth|dob|address|bank|routing|account/i;
  for (const s of steps) {
    for (const k of Object.keys(s.payload ?? {})) assert.doesNotMatch(k, sensitive, `${s.key}.payload.${k}`);
  }
});

test("a re-invite's first step says it re-sends the link", () => {
  const f = invite({ legal_name: "Riley Test", systems: [] }, { id: PERSON, email: "r@example.test" });
  assert.match(inviteSteps(f, "reinvite")[0].label, /sent again/);
  assert.doesNotMatch(inviteSteps(f, "onboarding")[0].label, /sent again/);
});

// ---- the offboarding checklist ----------------------------------------------------

const LEAVING = { employee_id: PERSON, last_day: "2026-09-30", reason: "Quit" };

test("offboarding: access first, then loose ends, then final pay, QuickBooks and the team list", () => {
  assert.deepEqual(
    offboardingSteps(offboard(LEAVING)).map((s) => [s.key, s.mode]),
    [
      ["shifts_release", "auto"],
      ["sign_in_block", "auto"],
      ["handover", "manual"],
      ["papers", "manual"],
      ["square_deactivate", "worker"],
      ["slack_deactivate", "manual"],
      ["google_group_remove", "manual"],
      ["yolink_remove", "manual"],
      ["emails_check", "manual"],
      ["permits_check", "manual"],
      ["final_pay", "manual"],
      ["qbo_terminate", "manual"],
      ["mark_inactive", "auto"],
    ],
  );
});

test("a company Google account cannot be ticked deleted until its mail, files and calendar are saved", () => {
  const google = (who: Parameters<typeof offboard>[1]) =>
    offboardingSteps(offboard(LEAVING, who)).filter((s) => s.key.startsWith("google_"));
  for (const who of [{ role: "manager" as const }, { email: "riley@withers-ventures.com" }]) {
    assert.deepEqual(google(who).map((s) => s.key), ["google_group_remove", "google_data_save", "google_account_delete"]);
    assert.deepEqual(google(who)[2].payload, { after: ["google_data_save"] });
  }
  // Nobody's account is known for the rest, so the group step says to look for one.
  assert.deepEqual(google({}).map((s) => s.key), ["google_group_remove"]);
  assert.match(google({})[0].detail.lines!.join(" "), /copy its mail and files to a manager before deleting it/);
});

// What each step still waits for, given the keys already done.
function waiting(body: Record<string, unknown>, done: string[], at: string) {
  const rows = offboardingSteps(offboard(body)).map((s) => ({
    ...s,
    payload: s.payload ?? {},
    status: done.includes(s.key) ? ("done" as const) : ("pending" as const),
  }));
  return rows.filter((s) => s.status === "pending" && stepWait(s, rows, new Date(at))).map((s) => s.key);
}

test("sign-in and Square wait for 3am after the last day; QuickBooks and the team list wait for final pay", () => {
  const night = ["sign_in_block", "square_deactivate"];
  const pay = ["qbo_terminate", "mark_inactive"];
  assert.deepEqual(waiting(LEAVING, [], "2026-10-01T06:59:00Z"), [...night, ...pay]);
  assert.deepEqual(waiting(LEAVING, [], "2026-10-01T07:00:00Z"), pay);
  assert.deepEqual(waiting({ ...LEAVING, block_when: "now" }, [], "2026-09-01T12:00:00Z"), pay);
  // Paid early: QuickBooks may go, but nobody leaves the list with their sign-in still open.
  assert.deepEqual(waiting(LEAVING, ["final_pay"], "2026-09-30T12:00:00Z"), [...night, "mark_inactive"]);
  assert.deepEqual(waiting(LEAVING, ["final_pay", "sign_in_block"], "2026-10-02T12:00:00Z"), []);
});

test("a held block waits with no date; an unknown choice means the night of the last day", () => {
  const held = offboardingSteps(offboard({ ...LEAVING, block_when: "hold" }));
  assert.deepEqual(stepWait({ payload: held[1].payload! }, [], new Date("2999-01-01")), { kind: "manager" });
  assert.equal(offboard({ ...LEAVING, block_when: "whenever" }).block_when, "last_day");
});

test("a step waiting for one the record does not have stays blocked", () => {
  const step = { payload: { after: ["final_pay"] } };
  assert.deepEqual(stepWait(step, [], new Date()), { kind: "step", label: "final_pay" });
});

test("a working day ends at 3am the next morning in Philadelphia, summer and winter", () => {
  assert.equal(endOfWorkday("2026-09-30").toISOString(), "2026-10-01T07:00:00.000Z");
  assert.equal(endOfWorkday("2026-12-31").toISOString(), "2027-01-01T08:00:00.000Z");
  // The nights the clocks change.
  assert.equal(endOfWorkday("2026-10-31").toISOString(), "2026-11-01T08:00:00.000Z");
  assert.equal(endOfWorkday("2027-03-13").toISOString(), "2027-03-14T07:00:00.000Z");
});
