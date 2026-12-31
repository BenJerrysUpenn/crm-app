// The missed-clock-in route answers 200 even when the alerts it exists to send
// did not go out, and bj-clockin-cron (droplet/clockin_cron.sh in
// withers-ventures-home) logs a run "ok" unless the JSON has a key ending in
// "Error". These tests pin that a failed email or text (alertError) and a
// shift whose time-entry lookup failed (unreadableError) each turn that key on,
// and that a quiet day, an unconfigured provider or an opted-out person does not.
// (withers-ventures-home #852; the cron's other error keys: lib/shiftNotice.test.ts)
//
//   npm test        (node --test; Node runs TypeScript directly)

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";

import { EVENT_TEMP_ID } from "./placeholderAccounts.ts";
import { loadAppModule, startFakeSupabase, type FakeSupabase } from "./testing/fakeSupabase.ts";

const { notify } = await loadAppModule<{ notify: (a: Record<string, unknown>) => Promise<{ sent_sms: boolean; failed?: string[] }> }>("lib/notify.ts");
const cron = await loadAppModule<{ GET: (request: Request) => Promise<Response> }>("app/api/cron/missed-clockins/route.ts");

const MANAGER = "00000000-0000-0000-0000-00000000000a";
const SAM = "00000000-0000-0000-0000-00000000000b";
const SAM_PHONE = "+12155550101";
const NOW = Date.parse("2026-12-01T15:00:00Z");
const minsAgo = (m: number) => new Date(NOW - m * 60000).toISOString();
const minsAhead = (m: number) => new Date(NOW + m * 60000).toISOString();

let db: FakeSupabase;
let providerStatus: { resend: number; quo: number };
let calls: string[];

function shift(id: number, starts_at: string, ends_at: string) {
  return { id, employee_id: SAM, location_id: null, starts_at, ends_at, position: null, notes: null, published: true };
}

beforeEach(() => {
  mock.timers.enable({ apis: ["Date"], now: NOW });
  db = startFakeSupabase({
    profiles: [
      { id: MANAGER, role: "manager", active: true, full_name: "Test Owner", phone: null, notif_prefs: {} },
      { id: SAM, role: "employee", active: true, full_name: "Sam Lee", phone: SAM_PHONE, notif_prefs: {} },
    ],
    shifts: [],
    availability: [],
    notifications: [],
    time_entries: [],
    shift_notices: [],
    shift_digests: [],
  });
  db.emails = { [SAM]: "sam@example.test", [MANAGER]: "boss@example.test" };
  process.env.RESEND_API_KEY = "re_test";
  process.env.QUO_API_KEY = "quo_test";
  process.env.QUO_PHONE_NUMBER_ID = "PNtest";
  process.env.QUO_TEXT_TO = SAM_PHONE;
  providerStatus = { resend: 200, quo: 200 };
  calls = [];
  db.external = async (request) => {
    const host = new URL(request.url).hostname;
    calls.push(host);
    const status = host === "api.resend.com" ? providerStatus.resend : providerStatus.quo;
    return new Response("{}", { status });
  };
});

afterEach(() => {
  mock.timers.reset();
  delete process.env.RESEND_API_KEY;
  delete process.env.QUO_API_KEY;
  delete process.env.QUO_PHONE_NUMBER_ID;
  delete process.env.QUO_TEXT_TO;
});

async function tick() {
  const res = await cron.GET(new Request("http://time.test/api/cron/missed-clockins"));
  assert.equal(res.status, 200);
  return res.json();
}

// Started 20 minutes ago: past both the employee (5) and manager (15) grace.
const lateShift = () => db.tables.shifts.push(shift(1, minsAgo(20), minsAhead(240)));

test("a quiet run and a run whose alerts all went out name no error key", async () => {
  assert.deepEqual(Object.keys(await tick()).filter((k) => k.endsWith("Error")), []);

  lateShift();
  const out = await tick();
  assert.deepEqual(out.flaggedEmployee, [1]);
  assert.deepEqual(out.flaggedManager, [1]);
  assert.deepEqual(Object.keys(out).filter((k) => k.endsWith("Error")), []);
});

test("a refused email on the nudge and the manager escalation are named in alertError", async () => {
  providerStatus = { resend: 401, quo: 401 };
  lateShift();
  const out = await tick();

  // The shift is still listed and the in-app row still written; only the error key is new.
  assert.deepEqual(out.flaggedEmployee, [1]);
  assert.deepEqual(out.flaggedManager, [1]);
  assert.deepEqual(db.rows("notifications").map((n) => n.sent_email), [false, false]);
  assert.match(out.alertError, /missed clock-in nudge shift #1: email not sent/);
  assert.match(out.alertError, /manager escalation shift #1: email not sent/);
});

test("notify names each refused channel, and not one that went out", async () => {
  providerStatus = { resend: 200, quo: 500 };
  const both = await notify({ userId: SAM, type: "missed_clockin", title: "t", body: "b", email: "sam@example.test", phone: SAM_PHONE });
  assert.deepEqual(both.failed, ["sms"]);
  providerStatus = { resend: 500, quo: 200 };
  const textWent = await notify({ userId: SAM, type: "missed_clockin", title: "t1", body: "b", email: "sam@example.test", phone: SAM_PHONE });
  assert.deepEqual(textWent.failed, ["email"]);
  providerStatus = { resend: 500, quo: 500 };
  const again = await notify({ userId: SAM, type: "missed_clockin", title: "t2", body: "b", email: "sam@example.test", phone: SAM_PHONE });
  assert.deepEqual(again.failed, ["email", "sms"]);
});

// The route's tests above reach notify with no phone (the shift's profile is
// not embedded), so the text channel's "not a failure" cases are pinned here.
test("notify does not name a text when Quo is not set up or the person turned texts off", async () => {
  providerStatus = { resend: 200, quo: 500 };
  delete process.env.QUO_PHONE_NUMBER_ID;
  const unset = await notify({ userId: SAM, type: "missed_clockin", title: "t", body: "b", phone: SAM_PHONE });
  assert.deepEqual(unset.failed, []);

  process.env.QUO_PHONE_NUMBER_ID = "PNtest";
  db.tables.profiles.find((p) => p.id === SAM)!.notif_prefs = { sms: false };
  const off = await notify({ userId: SAM, type: "missed_clockin", title: "t2", body: "b", phone: SAM_PHONE });
  assert.deepEqual(off.failed, []);
  assert.deepEqual(calls, []);
});

test("notify does not name a text held back because the list leaves the number out", async () => {
  process.env.QUO_TEXT_TO = "+12155550199";
  const held = await notify({ userId: SAM, type: "missed_clockin", title: "t", body: "b", phone: SAM_PHONE });
  assert.equal(held.sent_sms, false);
  assert.deepEqual(held.failed, []);
  assert.deepEqual(db.rows("notifications").map((n) => n.sent_sms), [false]);
  assert.deepEqual(calls, []);
});

test("a failed pre-shift reminder is named in alertError", async () => {
  providerStatus = { resend: 500, quo: 200 };
  db.tables.shifts.push(shift(2, minsAhead(20), minsAhead(300)));
  const out = await tick();
  assert.deepEqual(out.reminded, [2]);
  assert.match(out.alertError, /pre-shift reminder shift #2: email not sent/);
});

test("a failed clock-out reminder is named in alertError", async () => {
  providerStatus = { resend: 500, quo: 500 };
  db.tables.shifts.push(shift(3, minsAgo(400), minsAgo(60)));
  db.tables.time_entries.push({
    id: 9, employee_id: SAM, shift_id: 3, status: "open", clock_in_at: minsAgo(400), clock_out_at: null,
    clockout_reminder_sent_at: null, clockout_reminder_snoozed_until: null, clockout_reminder_dismissed_at: null,
  });
  const out = await tick();
  assert.deepEqual(out.clockoutReminded, [9]);
  assert.match(out.alertError, /clock-out reminder entry #9: email not sent/);
});

test("a provider that is not set up, or a person who opted out, is not a failed alert", async () => {
  delete process.env.RESEND_API_KEY;
  delete process.env.QUO_API_KEY;
  lateShift();
  assert.equal((await tick()).alertError, undefined);

  // Back on: the person has switched email and text off, then the alert type off.
  process.env.RESEND_API_KEY = "re_test";
  process.env.QUO_API_KEY = "quo_test";
  providerStatus = { resend: 500, quo: 500 };
  db.rows("notifications").length = 0;
  db.tables.profiles.find((p) => p.id === SAM)!.notif_prefs = { email: false, sms: false };
  db.tables.profiles.find((p) => p.id === MANAGER)!.notif_prefs = { missed_clockin: false };
  assert.equal((await tick()).alertError, undefined);
  assert.deepEqual(calls, []);
});

test("a notify that throws is named in alertError and the run still answers", async () => {
  lateShift();
  // Once the nudge has looked up the employee's email, the Supabase URL goes
  // missing, so notify() cannot build its client and throws.
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await realFetch(input, init);
    if (String(input instanceof Request ? input.url : input).includes("/auth/v1/admin/users/"))
      delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    return res;
  }) as typeof fetch;
  const out = await tick();
  assert.match(out.alertError, /missed clock-in nudge shift #1: .*supabaseUrl is required/);
  assert.deepEqual(out.flaggedEmployee, [1]);
});

test("a shift whose time entries cannot be read is named in unreadableError, and nobody is alerted for it", async () => {
  lateShift();
  db.missingTables = ["time_entries"];
  const out = await tick();
  assert.deepEqual(out.unreadable, [1]);
  assert.deepEqual(out.flaggedEmployee, []);
  assert.equal(out.unreadableError, "could not read time entries for shift #1");
  assert.deepEqual(calls, []);
});

// Event Temp stands for contractors at concession events, who never clock in
// here (the owner, 2026-12-31: no alert).
test("a placeholder account's shifts alert nobody, and a real person's beside them still do", async () => {
  db.tables.profiles.push({ id: EVENT_TEMP_ID, role: "employee", active: true, full_name: "Event Temp", phone: null, notif_prefs: {} });
  const temp = (id: number, starts_at: string) => ({ ...shift(id, starts_at, minsAhead(300)), employee_id: EVENT_TEMP_ID });
  db.tables.shifts.push(temp(4, minsAgo(20)), temp(5, minsAgo(20)), temp(6, minsAhead(20)));
  const quiet = await tick();
  assert.equal(quiet.checked, 0);
  assert.deepEqual([quiet.flaggedEmployee, quiet.flaggedManager, quiet.reminded], [[], [], []]);
  assert.deepEqual(db.rows("notifications"), []);
  assert.deepEqual(calls, []);

  lateShift();
  db.tables.shifts.push(shift(2, minsAhead(20), minsAhead(300)));
  const out = await tick();
  assert.deepEqual([out.flaggedEmployee, out.flaggedManager, out.reminded], [[1], [1], [2]]);
});
