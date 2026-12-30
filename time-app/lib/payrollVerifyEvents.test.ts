// How the timesheet checks name a catering event, through GET /api/payroll/verify
// against the stand-in Supabase (testing/fakeSupabase.ts), which returns only
// the columns the route asks for. Invented people and events.   npm test

import { test } from "node:test";
import assert from "node:assert/strict";

import { loadAppModule, startFakeSupabase } from "./testing/fakeSupabase.ts";

const verify = await loadAppModule<{ GET: (request: Request) => Promise<Response> }>("app/api/payroll/verify/route.ts");

const MANAGER = "00000000-0000-0000-0000-0000000000b1";
const SCOOPER = "00000000-0000-0000-0000-0000000000b2";

test("an event with no company is named for its contact, whether booked in the period or linked to one of its shifts", async () => {
  const deal = { staff_count: 1, company: null, contact_last_name: "Testcase", stage: "Booked Paid", event_type: "Party" };
  const db = startFakeSupabase({
    profiles: [
      { id: MANAGER, role: "manager", active: true, full_name: "Store Manager" },
      { id: SCOOPER, role: "employee", active: true, full_name: "Test Scooper" },
    ],
    // The period 2026-10-05 to 2026-10-18: one event in it, one dated after it
    // whose Catering shift is in it.
    deals: [
      { ...deal, id: 901, contact_first_name: "Booked", event_date: "2026-10-10" },
      { ...deal, id: 902, contact_first_name: "Linked", event_date: "2026-10-20" },
    ],
    shifts: [
      { id: 1, employee_id: SCOOPER, position: "Catering", deal_id: 902, starts_at: "2026-10-14T16:00:00Z", ends_at: "2026-10-14T19:00:00Z" },
    ],
    time_entries: [],
  });
  db.signIn(MANAGER);
  const res = await verify.GET(new Request("http://finance.test/api/payroll/verify?window_end=2026-10-18"));
  assert.equal(res.status, 200);
  const { findings } = (await res.json()) as { findings: { check: string; summary: string }[] };
  const cards = findings.filter((f) => f.check === "3.5").map((f) => f.summary);
  assert.equal(cards.length, 2, cards.join("\n"));
  assert.match(cards[0], /Booked Testcase:/);
  assert.match(cards[1], /Linked Testcase:/);
});
