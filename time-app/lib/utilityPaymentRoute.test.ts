// An owner approves a water and electric payment from the email's link:
// app/api/payroll/utilities/[id]/approve. Who may approve, and the states, are
// the database's too: supabase/migration_66_verify.sql.   npm test

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { loadAppModule, startFakeSupabase, type FakeSupabase } from "./testing/fakeSupabase.ts";
import { approvalText, dayText, itemized, type UtilityPayment, type UtilityPaymentStatus } from "./utilityPayment.ts";

type Handler = (request: Request, ctx: { params: { id: string } }) => Promise<Response>;
const approve = await loadAppModule<{ POST: Handler; GET?: Handler }>("app/api/payroll/utilities/[id]/approve/route.ts");

const OWNER = "00000000-0000-0000-0000-0000000000a1";
const MANAGER = "00000000-0000-0000-0000-0000000000a2";
const ID = "11111111-2222-4333-8444-555555555555";
const payment = (status: UtilityPaymentStatus = "approved"): UtilityPayment => ({
  id: ID, payee: "Example Landlord", electric_cents: 10000, water_cents: 2500, total_cents: 12500,
  arrive_by: "2027-01-01", approve_by: "2026-12-23", status,
});

let db: FakeSupabase;
let asked: unknown[];
beforeEach(() => {
  asked = [];
  db = startFakeSupabase({
    profiles: [
      { id: OWNER, role: "owner", active: false, full_name: "Owner" },
      { id: MANAGER, role: "manager", active: true, full_name: "Manager" },
    ],
  });
  db.rpc.approve_utility_payment = (args) => {
    asked.push(args);
    return args.p_id === ID ? [payment()] : [];
  };
});
const press = (id = ID) => approve.POST(new Request("http://finance.test/x", { method: "POST" }), { params: { id } });

test("an owner's press approves that payment and answers with it", async () => {
  db.signIn(OWNER);
  const res = await press();
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { payment: payment() });
  assert.deepEqual(asked, [{ p_id: ID }]);
});

test("a manager, or nobody signed in, approves nothing", async () => {
  assert.equal((await press()).status, 403);
  db.signIn(MANAGER);
  assert.equal((await press()).status, 403);
  assert.deepEqual(asked, []);
});

test("a link that is no payment is a 404, and a malformed one never reaches the database", async () => {
  db.signIn(OWNER);
  assert.equal((await press("99999999-2222-4333-8444-555555555555")).status, 404);
  assert.equal((await press("1")).status, 404);
  assert.equal(asked.length, 1);
});

test("before migration 66 the approval fails, and says so", async () => {
  delete db.rpc.approve_utility_payment;
  db.signIn(OWNER);
  const res = await press();
  assert.equal(res.status, 500);
  assert.ok((await res.json()).error);
});

test("fetching the link's API approves nothing: there is no GET", () => assert.equal(approve.GET, undefined));

test("the page says what is paid, and what each state means", () => {
  assert.equal(itemized(payment()), "$125.00 to Example Landlord: electric $100.00, water $25.00");
  assert.equal(dayText("2027-01-01"), "Jan 1, 2027");
  const title = (s: UtilityPaymentStatus) => approvalText(payment(s)).title;
  assert.deepEqual((["approved", "entering", "pressing"] as const).map(title), ["Approved", "Approved", "Approved"]);
  assert.match(approvalText(payment()).detail, /arrive by Jan 1, 2027/);
  assert.equal(title("scheduled"), "Already scheduled");
  assert.equal(title("unknown"), "Check QuickBooks");
  assert.equal(title("failed"), "Not paid");
  assert.equal(title("cancelled"), "Not needed");
  assert.equal(title("waiting"), "Not approved");
});
