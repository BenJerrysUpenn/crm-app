// An owner approves a water and electric payment from the email's link:
// app/api/payroll/utilities/[id]/approve, and the page the link opens. Who may approve, and the states, are
// the database's too: supabase/migration_66_verify.sql.   npm test

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { loadAppModule, startFakeSupabase, type FakeSupabase } from "./testing/fakeSupabase.ts";
import { approvalText, dayText, itemized, type UtilityPayment, type UtilityPaymentStatus } from "./utilityPayment.ts";

type Handler = (request: Request, ctx: { params: { id: string } }) => Promise<Response>;
const approve = await loadAppModule<{ POST: Handler; GET?: Handler }>("app/api/payroll/utilities/[id]/approve/route.ts");
const { default: ApprovePage } = await loadAppModule<{ default: (p: { params: { id: string } }) => Promise<ReactElement> }>(
  "app/payroll/utilities/[id]/page.tsx",
);

const OWNER = "00000000-0000-0000-0000-0000000000a1";
const MANAGER = "00000000-0000-0000-0000-0000000000a2";
const EMPLOYEE = "00000000-0000-0000-0000-0000000000a3";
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
      { id: EMPLOYEE, role: "employee", active: true, full_name: "Employee" },
    ],
  });
  db.rpc.approve_utility_payment = (args) => {
    asked.push(args);
    return args.p_id === ID ? [payment()] : [];
  };
});
const press = (id = ID) => approve.POST(new Request("http://finance.test/x", { method: "POST" }), { params: { id } });
const open = async () => renderToStaticMarkup(await ApprovePage({ params: { id: ID } }));

test("an owner's press approves that payment and answers with it", async () => {
  db.signIn(OWNER);
  const res = await press();
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { payment: payment() });
  assert.deepEqual(asked, [{ p_id: ID }]);
});

test("a manager, an employee, or nobody signed in, approves nothing", async () => {
  assert.equal((await press()).status, 403);
  for (const who of [MANAGER, EMPLOYEE]) {
    db.signIn(who);
    assert.equal((await press()).status, 403, who);
  }
  assert.deepEqual(asked, []);
});

test("a link that is no payment is a 404, and a malformed one never reaches the database", async () => {
  db.signIn(OWNER);
  assert.equal((await press("99999999-2222-4333-8444-555555555555")).status, 404);
  assert.equal((await press("1")).status, 404);
  assert.equal(asked.length, 1);
});

test("an approval that is too late is refused with the database's reason", async () => {
  // PostgREST's answer when a function raises without naming an errcode.
  db.rpc.approve_utility_payment = () =>
    Response.json({ code: "P0001", details: null, hint: null, message: "It is too late for this payment to arrive on time." }, { status: 400 });
  db.signIn(OWNER);
  const res = await press();
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: "It is too late for this payment to arrive on time." });
});

test("before migration 66 the approval fails, and says so", async () => {
  delete db.rpc.approve_utility_payment;
  db.signIn(OWNER);
  const res = await press();
  assert.equal(res.status, 500);
  assert.ok((await res.json()).error);
});

test("fetching the link's API approves nothing: there is no GET", () => assert.equal(approve.GET, undefined));

test("fetching the page as an owner approves nothing: only the browser's own press does", async () => {
  db.signIn(OWNER);
  assert.match(await open(), /Approving\.\.\./);
  assert.deepEqual(asked, []);
});

test("a manager who opens the link is told only an owner can approve", async () => {
  db.signIn(MANAGER);
  const page = await open();
  assert.match(page, /Only an owner can approve a payment\. Nothing was approved\./);
  assert.doesNotMatch(page, /Approving/);
});

test("an employee who opens the link is refused as on every finance page", async () => {
  db.signIn(EMPLOYEE);
  const page = await open();
  assert.match(page, /Finance is for managers only\./);
  assert.doesNotMatch(page, /Approving/);
});

test("the page itemizes what is paid, to whom", () => {
  assert.equal(itemized(payment()), "$125.00 to Example Landlord: electric $100.00, water $25.00");
});

test("a day reads as that calendar day, whatever the reader's timezone", () => {
  const here = process.env.TZ;
  try {
    for (const zone of ["America/Los_Angeles", "Pacific/Kiritimati"]) {
      process.env.TZ = zone;
      assert.equal(dayText("2027-01-01"), "Jan 1, 2027", zone);
    }
  } finally {
    if (here === undefined) delete process.env.TZ;
    else process.env.TZ = here;
  }
});

test("a payment being scheduled reads as approved, with the day it arrives by", () => {
  for (const status of ["approved", "entering", "pressing"] as const) {
    const { title, detail } = approvalText(payment(status));
    assert.equal(title, "Approved", status);
    assert.match(detail, /arrive by Jan 1, 2027/, status);
  }
});

test("a payment QuickBooks may already have sends the owner to QuickBooks", () => {
  assert.equal(approvalText(payment("scheduled")).title, "Already scheduled");
  const unknown = approvalText(payment("unknown"));
  assert.equal(unknown.title, "Check QuickBooks");
  assert.match(unknown.detail, /Look there before paying it again/);
});

test("a payment that did not go out never reads as approved", () => {
  const title = (status: UtilityPaymentStatus) => approvalText(payment(status)).title;
  assert.equal(title("failed"), "Not paid");
  assert.equal(title("cancelled"), "Not needed");
  assert.equal(title("waiting"), "Not approved");
});
