// STORY (the owner, 2026-12-24): a ride strictly for business that a staff
// member paid for themselves is paid back. It is a just in case: whoever
// orders rides has a company card, and a ride on that card stays a Lyft ride
// report, which pays nothing.
//
// The staff member picks "Uber or Lyft (I paid)", types what the ride cost and
// adds its Receipt, which is required. An Approver decides it like any other
// Travel Reimbursement, and payroll pays the fare. Driven through the route
// handlers and page loaders against the stand-in Supabase; the screens are in
// personallyPaidRideScreens.test.ts, and the database's copy is
// supabase/migration_63_verify.sql. Invented people.
//
//   npm test

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import { loadAppModule, startFakeSupabase, type FakeSupabase } from "./testing/fakeSupabase.ts";
import { addDays } from "./coverage.ts";
import { dayKey } from "./format.ts";

type Handler = (request: Request, ctx?: { params: Record<string, string> }) => Promise<Response>;
const create = await loadAppModule<{ POST: Handler }>("app/api/reimbursements/route.ts");
const one = await loadAppModule<{ PATCH: Handler }>("app/api/reimbursements/[id]/route.ts");
const decide = await loadAppModule<{ POST: Handler }>("app/api/payroll/reimbursements/[id]/decide/route.ts");
const adjust = await loadAppModule<{ POST: Handler }>("app/api/payroll/reimbursements/[id]/adjust/route.ts");
const { loadMine, loadQueue } = await loadAppModule<typeof import("./reimbursements/load.ts")>("lib/reimbursements/load.ts");
const { createClient } = await loadAppModule<typeof import("./supabase/server.ts")>("lib/supabase/server.ts");

const MANAGER = "00000000-0000-0000-0000-0000000000a2";
const RIDER = "00000000-0000-0000-0000-0000000000b1";
const DRIVER = "00000000-0000-0000-0000-0000000000b2";
const TODAY = dayKey(new Date().toISOString());
const YESTERDAY = addDays(TODAY, -1);
const RECEIPT = `${RIDER}/receipts/1-ride.jpg`;
/** A Catering Event with no round-trip miles, whose quote charged mileage: a car trip there waits for the miles. */
const EVENT = 501;

const req = (method: string, body: unknown) => new Request("http://time.test/api/reimbursements", { method, body: JSON.stringify(body) });
const at = (id: number) => ({ params: { id: String(id) } });
const ride = (over: Record<string, unknown> = {}) => ({
  reason: { kind: "errands", note: "Restaurant Depot" }, trip_date: YESTERDAY, mileage: { mode: "ride" }, ride_fare: "18.34", receipt_paths: [RECEIPT], ...over,
});

let db: FakeSupabase;
let mails: Record<string, unknown>[];
beforeEach(() => {
  process.env.RESEND_API_KEY = "re_test";
  mails = [];
  db = startFakeSupabase({
    profiles: [
      { id: MANAGER, role: "manager", active: true, full_name: "Mira Manager", phone: null, notif_prefs: {} },
      { id: RIDER, role: "employee", active: true, full_name: "Rae Rider", phone: null, notif_prefs: {} },
      { id: DRIVER, role: "employee", active: true, full_name: "Dee Driver", phone: null, notif_prefs: {} },
    ],
    mileage_rates: [{ starts_on: "2026-07-01", cents_per_mile: 76 }],
    deals: [{ id: EVENT, stage: "Event Complete", event_date: YESTERDAY, event_start_time: "14:00", company: "Acme", venue_name: "Hall", venue_address: "1 Main St", round_trip_miles: null }],
    travel_reimbursements: [], travel_reimbursement_adjustments: [], notifications: [], quote_jobs: [],
  });
  db.rpc.event_mileage_caps = () => [{ deal_id: EVENT, cap_cents_per_mile: 0, basis: "no_miles_on_deal" }];
  db.storage[`travel-reimbursements/${RECEIPT}`] = new TextEncoder().encode("jpeg");
  db.storage["travel-reimbursements/adjustments/1/9-e.png"] = new TextEncoder().encode("evidence");
  db.external = async (request) => {
    mails.push(JSON.parse(await request.text()));
    return new Response("{}");
  };
});

const rows = () => db.rows("travel_reimbursements");
async function submit(over: Record<string, unknown> = {}) {
  db.signIn(RIDER);
  return create.POST(req("POST", ride(over)));
}
async function mine() {
  const r = await loadMine(createClient(), RIDER);
  assert.ok(r.ok);
  return r.reimbursements[0];
}

test("story: a ride they paid for is Submitted at its fare, and the Approvers are told the amount", async () => {
  assert.equal((await submit()).status, 200);
  assert.equal(rows()[0].mileage_mode, "ride");
  assert.equal(rows()[0].ride_fare_cents, 1834);
  assert.equal((await mine()).amounts.total_cents, 1834);
  const [notice] = db.rows("notifications");
  assert.equal(notice.user_id, MANAGER);
  assert.match(String(notice.body), /\$18\.34/);
});

test("story: without the Receipt it is refused and nothing is written, whatever is confirmed", async () => {
  const res = await submit({ receipt_paths: [], no_receipt_confirmed: true });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /receipt/);
  assert.equal(rows().length, 0);
});

test("story: a ride to a Catering Event pays the fare at once: it neither takes nor waits for the deal's miles", async () => {
  assert.equal((await submit({ reason: { kind: "catering_event", event_id: EVENT } })).status, 200);
  assert.equal(rows()[0].miles, 0);
  assert.equal(db.rows("quote_jobs").length, 0, "no miles recalculation is queued for a ride");
  db.signIn(MANAGER);
  const res = await decide.POST(req("POST", { action: "approve" }), at(1));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).reimbursement.amounts.total_cents, 1834);
  assert.match(String(mails[0].text), /Ride fare: \$18\.34\nAmount: \$18\.34/);
});

test("story: the staff member can fix the fare, or turn a car trip into a ride, which drops a Mileage Adjustment", async () => {
  await submit();
  assert.equal((await one.PATCH(req("PATCH", ride({ ride_fare: "20" })), at(1))).status, 200);
  assert.equal((await mine()).amounts.total_cents, 2000);
  Object.assign(rows()[0], { mileage_mode: "typed", miles: 0, tolls_cents: 400, ride_fare_cents: 0, mileage_cents_override: 500 });
  assert.equal((await one.PATCH(req("PATCH", ride()), at(1))).status, 200);
  assert.equal(rows()[0].mileage_cents_override, null);
  assert.equal(rows()[0].tolls_cents, 0);
  assert.equal((await mine()).amounts.total_cents, 1834);
});

test("story: an Approver adjusts a ride's fare and only its fare, never to $0.00; a car trip has no fare to adjust", async () => {
  await submit();
  db.signIn(MANAGER);
  const change = { field: "ride_fare", amount: "15", note: "Tip not covered", evidence_path: "adjustments/1/9-e.png" };
  const tolls = await adjust.POST(req("POST", { ...change, field: "tolls" }), at(1));
  assert.equal(tolls.status, 400);
  assert.match((await tolls.json()).error, /no Tolls to adjust/);
  const zero = await adjust.POST(req("POST", { ...change, amount: "0" }), at(1));
  assert.equal(zero.status, 400);
  assert.match((await zero.json()).error, /Reject it instead/);
  const res = await adjust.POST(req("POST", change), at(1));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).reimbursement.amounts.total_cents, 1500);
  assert.match(String(db.rows("notifications").at(-1)!.body), /Uber or Lyft fare changed from \$18\.34 to \$15\.00/);
  Object.assign(rows()[0], { mileage_mode: "typed", miles: 5, ride_fare_cents: 0 });
  assert.equal((await adjust.POST(req("POST", change), at(1))).status, 400);
});

test("story: the queue shows a rider and a driver to the same Catering Event beside each other", async () => {
  await submit({ reason: { kind: "catering_event", event_id: EVENT } });
  db.signIn(DRIVER);
  await create.POST(req("POST", { reason: { kind: "catering_event", event_id: EVENT }, trip_date: YESTERDAY, mileage: { mode: "deal" } }));
  db.signIn(MANAGER);
  const q = await loadQueue(createClient(), { id: MANAGER, role: "manager", active: true });
  assert.ok(q.ok);
  assert.deepEqual(q.submitted.map((i) => i.also), [
    [{ full_name: "Dee Driver", miles: 0, ride_fare_cents: 0 }],
    [{ full_name: "Rae Rider", miles: 0, ride_fare_cents: 1834 }],
  ]);
});
