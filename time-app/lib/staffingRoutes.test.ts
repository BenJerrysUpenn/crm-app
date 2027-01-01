// The Team page's staffing records, driven through the real route handlers
// (app/api/staffing/**, app/api/profiles) against a stand-in Supabase: what
// adding, offboarding and ticking off a step does to the person's login,
// profile and shifts. docs/staffing.md is the spec; its hard rule is that no
// path deletes a person, so their payroll hours survive.
//
// Stand-in Supabase: lib/testing/fakeSupabase.ts.
//
//   npm test        (node --test; Node runs TypeScript directly)

import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createElement, type Context, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { loadAppModule, SERVICE_KEY, startFakeSupabase, type FakeSupabase } from "./testing/fakeSupabase.ts";

type Ctx<P> = { params: P };
type Handler<P = Record<string, never>> = (request: Request, ctx: Ctx<P>) => Promise<Response>;

const create = await loadAppModule<{ POST: Handler }>("app/api/staffing/route.ts");
const run = await loadAppModule<{ POST: Handler<{ id: string }> }>("app/api/staffing/[id]/run/route.ts");
const record = await loadAppModule<{ PATCH: Handler<{ id: string }> }>("app/api/staffing/[id]/route.ts");
const steps = await loadAppModule<{ PATCH: Handler<{ id: string; key: string }> }>(
  "app/api/staffing/[id]/steps/[key]/route.ts",
);
const profiles = await loadAppModule<{ POST: Handler }>("app/api/profiles/route.ts");
const cron = await loadAppModule<{ GET: (request: Request) => Promise<Response> }>("app/api/cron/missed-clockins/route.ts");
const { runDueOffboardings } = await loadAppModule<typeof import("./staffing/execute.ts")>("lib/staffing/execute.ts");
const { readInvite } = await loadAppModule<typeof import("./inviteLink.ts")>("lib/inviteLink.ts");
const { createClient } = await loadAppModule<typeof import("./supabase/server.ts")>("lib/supabase/server.ts");

const require = createRequire(import.meta.url);
const { AppRouterContext } = require("next/dist/shared/lib/app-router-context.shared-runtime.js") as { AppRouterContext: Context<unknown> };
const { PathnameContext } = require("next/dist/shared/lib/hooks-client-context.shared-runtime.js") as { PathnameContext: Context<string | null> };

const MANAGER = "00000000-0000-0000-0000-00000000000a";
const SAM = "00000000-0000-0000-0000-00000000000b"; // a shift lead with manager access
const KIT = "00000000-0000-0000-0000-00000000000c";

type Step = { key: string; label: string; mode: string; status: string; result: string | null; completed_by: string | null };
type Rec = { id: number; status: string; employee_id: string | null; steps: Step[] };

let db: FakeSupabase;
let revoked: string[];

beforeEach(() => {
  delete process.env.RESEND_API_KEY; // invites go out through Supabase's own mail
  delete process.env.STARTER_PASSWORD;
  delete process.env.NEXT_PUBLIC_SITE_URL;
  db = startFakeSupabase({
    profiles: [
      { id: MANAGER, role: "manager", active: true, full_name: "Test Manager" },
      { id: SAM, role: "manager", active: true, full_name: "Sam Lee", last_day: null },
      { id: KIT, role: "employee", active: true, full_name: "Kit Doe" },
    ],
    time_entries: [{ id: 1, employee_id: SAM, clock_in_at: "2026-09-01T14:00:00Z", clock_out_at: "2026-09-01T20:00:00Z" }],
    shifts: [
      { id: 1, employee_id: SAM, starts_at: "2026-09-15T20:00:00Z", ends_at: "2026-09-16T04:30:00Z", position: "Closer" }, // to 12:30am
      { id: 2, employee_id: SAM, starts_at: "2026-09-16T20:00:00Z", ends_at: "2026-09-17T02:00:00Z", position: "Closer" },
      { id: 3, employee_id: KIT, starts_at: "2026-09-16T20:00:00Z", ends_at: "2026-09-17T02:00:00Z", position: "Scooper" },
    ],
    staff_lifecycle: [],
    staff_lifecycle_steps: [],
  });
  db.authUsers = [
    { id: MANAGER, email: "manager@example.test" },
    { id: SAM, email: "sam@example.test" },
    { id: KIT, email: "kit@example.test" },
  ];
  revoked = [];
  db.rpc = {
    revoke_user_sessions: (args) => {
      revoked.push(String(args.uid));
      return 2;
    },
  };
  db.signIn(MANAGER);
});

const post = (handler: Handler, url: string, body: unknown) =>
  handler(new Request(`http://time.test${url}`, { method: "POST", body: JSON.stringify(body) }), { params: {} });

async function submit(body: Record<string, unknown>): Promise<{ status: number; json: { record?: Rec; error?: string } }> {
  const res = await post(create.POST, "/api/staffing", body);
  return { status: res.status, json: await res.json() };
}
async function runRecord(id: number) {
  const res = await run.POST(new Request(`http://time.test/api/staffing/${id}/run`, { method: "POST" }), {
    params: { id: String(id) },
  });
  return { status: res.status, json: (await res.json()) as { record?: Rec; error?: string } };
}
async function tick(id: number, key: string, body: Record<string, unknown> = {}) {
  const res = await steps.PATCH(
    new Request(`http://time.test/api/staffing/${id}/steps/${key}`, { method: "PATCH", body: JSON.stringify(body) }),
    { params: { id: String(id), key } },
  );
  return { status: res.status, json: (await res.json()) as { record?: Rec; error?: string } };
}

const setStatus = async (id: number, status: unknown) => {
  const res = await record.PATCH(
    new Request(`http://time.test/api/staffing/${id}`, { method: "PATCH", body: JSON.stringify({ status }) }),
    { params: { id: String(id) } },
  );
  return { status: res.status, json: (await res.json()) as { record?: Rec; error?: string } };
};

const profile = (id: string) => db.rows("profiles").find((r) => r.id === id)!;
const authUser = (id: string) => db.authUsers.find((u) => u.id === id)!;
const step = (rec: Rec, key: string) => rec.steps.find((s) => s.key === key)!;
const offboardSam = (extra: Record<string, unknown> = {}) =>
  submit({ kind: "offboarding", employee_id: SAM, last_day: "2026-09-15", reason: "Quit", ...extra });

// ---- offboarding -------------------------------------------------------------

// Offboards Sam as if it were `now` on the server's clock.
async function at<T>(now: string, act: () => Promise<T>): Promise<T> {
  mock.timers.enable({ apis: ["Date"], now: new Date(now) });
  try {
    return await act();
  } finally {
    mock.timers.reset();
  }
}
const shiftOwner = (id: number) => db.rows("shifts").find((r) => r.id === id)!.employee_id;
const BEFORE = "2026-09-10T15:00:00Z";
const LAST_NIGHT = new Date("2026-09-16T07:00:00Z"); // 3am after Sam's last day, the 15th

test("offboarding ahead of the last day records it and opens the later shifts; they keep their sign-in, role and last shift", async () => {
  const { status, json } = await at(BEFORE, () => offboardSam());
  assert.equal(status, 200);
  assert.equal(step(json.record!, "shifts_release").result, "1 upcoming shift opened");
  assert.deepEqual([shiftOwner(1), shiftOwner(2), shiftOwner(3)], [SAM, null, KIT]);
  assert.equal(profile(SAM).last_day, "2026-09-15");
  assert.equal(authUser(SAM).ban_duration, undefined);
  assert.equal(profile(SAM).role, "manager");
  assert.equal(profile(SAM).active, true);
});

test("the five-minute check blocks the sign-in at 3am after the last day, not before, and leaves them on payroll", async () => {
  const { json } = await at(BEFORE, () => offboardSam());
  assert.deepEqual(await runDueOffboardings(new Date(LAST_NIGHT.getTime() - 1000)), { errors: [] });
  assert.equal(authUser(SAM).ban_duration, undefined);

  assert.deepEqual(await runDueOffboardings(LAST_NIGHT), { errors: [] });
  assert.equal(authUser(SAM).ban_duration, "876000h");
  assert.deepEqual(revoked, [SAM]);
  assert.equal(profile(SAM).role, "employee");
  assert.equal(profile(SAM).active, true); // a missed punch can still be added
  const block = db.rows("staff_lifecycle_steps").find((s) => s.lifecycle_id === json.record!.id && s.key === "sign_in_block")!;
  assert.equal(block.status, "done");
  assert.equal(block.completed_by, null);

  await runDueOffboardings(LAST_NIGHT);
  assert.equal(revoked.length, 1); // done once
});

test("Block now signs them out as soon as the form is sent", async () => {
  await at(BEFORE, () => offboardSam({ block_when: "now" }));
  assert.equal(authUser(SAM).ban_duration, "876000h");
  assert.equal(profile(SAM).active, true);
});

test("a held sign-in block waits for a manager however late it is, then runs when they say so", async () => {
  profile(SAM).archived_at = "2026-08-01T12:00:00Z"; // hidden from the list long before this
  const { json } = await at(BEFORE, () => offboardSam({ block_when: "hold" }));
  const id = json.record!.id;
  await runDueOffboardings(new Date("2999-01-01T00:00:00Z"));
  await runRecord(id);
  await tick(id, "final_pay");
  assert.equal(authUser(SAM).ban_duration, undefined);
  assert.equal(profile(SAM).role, "manager");

  const release = (key: string) =>
    run.POST(new Request(`http://time.test/api/staffing/${id}/run`, { method: "POST", body: JSON.stringify({ release: key }) }), { params: { id: String(id) } });
  await release("final_pay"); // not held: nothing to let go of
  assert.equal(authUser(SAM).ban_duration, undefined);
  await release("sign_in_block");
  assert.equal(authUser(SAM).ban_duration, "876000h");
  assert.equal(profile(SAM).active, false);
  assert.equal(profile(SAM).archived_at, "2026-08-01T12:00:00Z");
});

test("a manager cannot let go of the block held on an owner", async () => {
  addOwners();
  db.signIn(OWNER);
  const { json } = await offboardOtherOwner({ block_when: "hold" });
  db.signIn(MANAGER);
  const id = json.record!.id;
  const res = await run.POST(new Request(`http://time.test/api/staffing/${id}/run`, { method: "POST", body: JSON.stringify({ release: "sign_in_block" }) }), { params: { id: String(id) } });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /Only an owner/);
  assert.equal(authUser(OTHER_OWNER).ban_duration, undefined);
  await runDueOffboardings(new Date("2999-01-01T00:00:00Z"));
  assert.equal(authUser(OTHER_OWNER).ban_duration, undefined);
});

test("ticking final pay takes them off the team list, and only then can QuickBooks be ticked", async () => {
  const { json } = await at(BEFORE, () => offboardSam({ block_when: "now" }));
  const id = json.record!.id;
  const early = await tick(id, "qbo_terminate");
  assert.equal(early.status, 400);
  assert.equal(early.json.error, "Do this first: Final pay submitted.");

  db.rows("shifts").push({ id: 9, employee_id: SAM, starts_at: "2999-01-01T20:00:00Z", ends_at: "2999-01-02T02:00:00Z", position: "Closer" });
  const paid = await tick(id, "final_pay");
  assert.equal(step(paid.json.record!, "mark_inactive").status, "done");
  assert.equal(profile(SAM).active, false);
  assert.ok(profile(SAM).archived_at);
  assert.equal(shiftOwner(9), null); // given to them after the last day was recorded
  assert.equal((await tick(id, "qbo_terminate")).status, 200);
});

test("final pay ticked before the last day waits: they leave the list once the sign-in is blocked", async () => {
  const { json } = await at(BEFORE, () => offboardSam());
  await at(BEFORE, () => tick(json.record!.id, "final_pay"));
  assert.equal(profile(SAM).active, true);
  await runDueOffboardings(LAST_NIGHT);
  assert.equal(authUser(SAM).ban_duration, "876000h");
  assert.equal(profile(SAM).active, false);
});

test("a step waiting for the night can be ticked early by hand, and the check closes the checklist once its own steps are done", async () => {
  await at(BEFORE, async () => {
    const { json } = await offboardSam();
    for (const s of json.record!.steps.filter((x) => x.mode !== "auto")) {
      const ticked = await tick(json.record!.id, s.key);
      assert.equal(ticked.status, 200, s.key); // Square waits for the last night; the manager did it early
      assert.equal(ticked.json.record!.status, "open");
    }
  });
  await runDueOffboardings(LAST_NIGHT);
  assert.equal(db.rows("staff_lifecycle")[0].status, "done");
});

test("final pay can't be skipped, only ticked with a note", async () => {
  const { json } = await offboardSam();
  const skipped = await tick(json.record!.id, "final_pay", { skipped: true });
  assert.equal(skipped.status, 400);
  assert.match(skipped.json.error ?? "", /can't be skipped/);
  assert.equal(profile(SAM).active, true);
  const noted = await tick(json.record!.id, "final_pay", { note: "never worked a shift" });
  assert.equal(step(noted.json.record!, "final_pay").result, "never worked a shift");
});

test("offboarding deletes nobody: the profile, the auth user and their hours all remain", async () => {
  const { json } = await offboardSam({ block_when: "now" });
  await tick(json.record!.id, "final_pay");
  assert.ok(db.rows("profiles").some((r) => r.id === SAM));
  assert.ok(db.authUsers.some((u) => u.id === SAM));
  assert.equal(db.rows("time_entries").filter((r) => r.employee_id === SAM).length, 1);
});

test("someone already being offboarded cannot be offboarded twice", async () => {
  await at(BEFORE, () => offboardSam());
  const again = await offboardSam();
  assert.equal(again.status, 409);
  assert.equal(db.rows("staff_lifecycle").length, 1);
});

test("offboarding someone whose setup is unfinished stops that setup, and nobody else's", async () => {
  process.env.RESEND_API_KEY = "test-resend-key";
  const status = (id: number) => db.rows("staff_lifecycle").find((r) => r.id === id)!.status;
  const added = (await addSamBack()).json.record!;
  const reinvited = (await submit({ kind: "reinvite", employee_id: SAM, legal_name: "Sam Lee" })).json.record!;
  const kit = (await submit({ kind: "reinvite", employee_id: KIT, legal_name: "Kit Doe" })).json.record!;
  assert.deepEqual([status(added.id), status(reinvited.id)], ["open", "open"]);
  const gone = await at(BEFORE, () => offboardSam());
  assert.equal(gone.status, 200);
  assert.deepEqual([status(added.id), status(reinvited.id)], ["cancelled", "cancelled"]);
  assert.equal(status(gone.json.record!.id), "open");
  assert.equal(status(kit.id), "open");
});

test("an offboarding whose setup checklist cannot be stopped is refused and says so", async () => {
  process.env.RESEND_API_KEY = "test-resend-key";
  await addSamBack();
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    if (new URL(req.url).pathname === "/rest/v1/staff_lifecycle" && req.method === "PATCH")
      return new Response(JSON.stringify({ message: "timeout" }), { status: 500, headers: { "content-type": "application/json" } });
    return real(input, init);
  }) as typeof fetch;
  const res = await offboardSam({ block_when: "now" });
  globalThis.fetch = real;
  assert.equal(res.status, 500);
  assert.equal(res.json.error, "Their setup checklist could not be stopped: timeout");
  assert.deepEqual(db.rows("staff_lifecycle").map((r) => [r.kind, r.status]), [["onboarding", "open"]]);
  assert.equal(authUser(SAM).ban_duration, undefined);
});

test("a setup checklist stop that fails without a message still refuses the offboarding", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    if (new URL(req.url).pathname === "/rest/v1/staff_lifecycle" && req.method === "PATCH")
      return new Response("", { status: 503 });
    return real(input, init);
  }) as typeof fetch;
  const res = await offboardSam();
  globalThis.fetch = real;
  assert.equal(res.status, 500);
  assert.equal(res.json.error, "Their setup checklist could not be stopped: no reason given");
  assert.deepEqual(db.rows("staff_lifecycle"), []);
});

test("a sign-in block that fails is tried three times, reported each time, then waits for a manager", async () => {
  const { json } = await at(BEFORE, () => offboardSam());
  db.rpc = {}; // revoke_user_sessions is missing
  for (let i = 0; i < 3; i++) {
    const { errors } = await runDueOffboardings(LAST_NIGHT);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /^offboarding #\d+ sign_in_block: revoke_user_sessions: /);
  }
  assert.deepEqual(await runDueOffboardings(LAST_NIGHT), { errors: [] });
  assert.equal(profile(SAM).role, "manager");

  db.rpc = { revoke_user_sessions: (args) => (revoked.push(String(args.uid)), 1) };
  const retried = (await runRecord(json.record!.id)).json.record!;
  assert.equal(step(retried, "sign_in_block").status, "done");
  assert.equal(profile(SAM).role, "employee");
});

test("the five-minute check runs offboardings, and a failed one fails its run (a key ending in Error)", async () => {
  delete process.env.CRON_SECRET;
  await at(BEFORE, () => offboardSam());
  const check = () => at(LAST_NIGHT.toISOString(), async () => (await cron.GET(new Request("http://time.test/api/cron/missed-clockins"))).json());
  const working = db.rpc;
  db.rpc = {};
  assert.match(((await check()) as { offboardingError?: string }).offboardingError ?? "", /sign_in_block/);
  db.rpc = working;
  assert.equal(((await check()) as { offboardingError?: string }).offboardingError, undefined);
  assert.equal(authUser(SAM).ban_duration, "876000h");
});

test("one offboarding that cannot be read does not stop the others", async () => {
  await at(BEFORE, () => offboardSam());
  await at(BEFORE, () => submit({ kind: "offboarding", employee_id: KIT, last_day: "2026-09-15", reason: "Quit" }));
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(new Request(input, init).url);
    if (url.pathname === "/rest/v1/staff_lifecycle" && url.searchParams.get("id") === "eq.1")
      return new Response(JSON.stringify({ message: "timeout" }), { status: 500, headers: { "content-type": "application/json" } });
    return real(input, init);
  }) as typeof fetch;
  const { errors } = await runDueOffboardings(LAST_NIGHT);
  assert.deepEqual(errors, ["offboarding #1: staffing load record: timeout"]);
  assert.equal(authUser(KIT).ban_duration, "876000h");
});

test("a login ban the auth service refuses leaves their role and sessions alone until Run", async () => {
  const GONE = "00000000-0000-0000-0000-00000000000d"; // a profile with no auth account
  db.rows("profiles").push({ id: GONE, role: "manager", active: true, full_name: "Lee Gone" });
  const { json } = await submit({ kind: "offboarding", employee_id: GONE, last_day: "2026-09-15", reason: "Quit", block_when: "now" });
  assert.equal(step(json.record!, "sign_in_block").status, "failed");
  assert.match(step(json.record!, "sign_in_block").result ?? "", /not found/i);
  assert.deepEqual(revoked, []);
  assert.equal(profile(GONE).role, "manager");

  db.authUsers.push({ id: GONE, email: "lee@example.test" });
  const retried = (await runRecord(json.record!.id)).json.record!;
  assert.equal(step(retried, "sign_in_block").status, "done");
  assert.equal(authUser(GONE).ban_duration, "876000h");
});

// docs/staffing.md, "Apply first": without migration 44 the Team page's
// add / re-invite / offboard actions fail. They fail before acting on anyone.
test("before migration 44 is applied, a staffing form is refused with the database's error and nobody's access changes", async () => {
  db.missingTables.push("staff_lifecycle", "staff_lifecycle_steps");
  await assert.rejects(offboardSam(), /staff_lifecycle/); // the 500 of an unhandled database error
  assert.equal(authUser(SAM).ban_duration, undefined);
  assert.deepEqual(revoked, []);
  assert.equal(profile(SAM).active, true);

  const add = await submit({ kind: "onboarding", legal_name: "Robin Test", email: "robin@example.test", systems: [] });
  assert.equal(add.status, 400);
  assert.equal(db.authUsers.some((u) => u.email === "robin@example.test"), false);
});

test("a manager cannot offboard themself", async () => {
  const { status, json } = await submit({ kind: "offboarding", employee_id: MANAGER, last_day: "2026-09-15", reason: "Quit" });
  assert.equal(status, 400);
  assert.equal(json.error, "You cannot offboard yourself");
  assert.deepEqual(db.rows("staff_lifecycle"), []);
  assert.equal(authUser(MANAGER).ban_duration, undefined);
});

test("offboarding someone with no profile is refused before anything is written", async () => {
  const { status, json } = await submit({
    kind: "offboarding",
    employee_id: "00000000-0000-0000-0000-0000000000ff",
    last_day: "2026-09-15",
    reason: "Quit",
  });
  assert.equal(status, 400);
  assert.equal(json.error, "No such team member.");
  assert.deepEqual(db.rows("staff_lifecycle"), []);
});

test("only a manager may submit, run, tick off or cancel a staffing record", async () => {
  const { json } = await offboardSam({ last_day: "2999-12-31" });
  db.signIn(KIT);
  assert.equal((await submit({ kind: "offboarding", employee_id: SAM, last_day: "2026-09-15", reason: "Quit" })).status, 403);
  assert.equal((await runRecord(json.record!.id)).status, 403);
  assert.equal((await tick(json.record!.id, "final_pay")).status, 403);
  assert.equal((await setStatus(json.record!.id, "cancelled")).status, 403);
  assert.equal(profile(SAM).active, true);
  assert.equal(db.rows("staff_lifecycle").find((r) => r.id === json.record!.id)!.status, "open");
});

test("an unknown form kind is refused", async () => {
  const { status, json } = await submit({ kind: "promote" });
  assert.equal(status, 400);
  assert.equal(json.error, "Unknown form kind");
});

test("a cancelled record does not run", async () => {
  const { json } = await offboardSam({ last_day: "2999-12-31" });
  const id = json.record!.id;
  const res = await record.PATCH(
    new Request(`http://time.test/api/staffing/${id}`, { method: "PATCH", body: JSON.stringify({ status: "cancelled" }) }),
    { params: { id: String(id) } },
  );
  assert.equal(((await res.json()) as { record: Rec }).record.status, "cancelled");
  await runRecord(id);
  await runDueOffboardings(new Date("3000-01-02T00:00:00Z"));
  assert.equal(authUser(SAM).ban_duration, undefined);
  assert.equal(profile(SAM).active, true);
});

test("a cancelled record reopened runs again; 'done' cannot be set by hand", async () => {
  const { json } = await offboardSam({ last_day: "2999-12-31" });
  const id = json.record!.id;
  await setStatus(id, "cancelled");

  const done = await setStatus(id, "done");
  assert.equal(done.status, 400);
  assert.equal(done.json.error, "status must be open or cancelled");

  assert.equal((await setStatus(id, "open")).json.record!.status, "open");
  assert.equal((await tick(id, "slack_deactivate")).json.record!.status, "open");
  await runDueOffboardings(new Date("3000-01-02T00:00:00Z"));
  assert.equal(authUser(SAM).ban_duration, "876000h");
});

test("reopening a step on a cancelled record leaves the record cancelled", async () => {
  const { json } = await offboardSam({ last_day: "2999-12-31" });
  const id = json.record!.id;
  await setStatus(id, "cancelled");
  const reopened = await tick(id, "final_pay", { reopen: true });
  assert.equal(reopened.status, 200);
  assert.equal(reopened.json.record!.status, "cancelled");
  await runRecord(id);
  assert.equal(profile(SAM).active, true);
});

// ---- adding an employee ----------------------------------------------------------

const ROBIN = { kind: "onboarding", legal_name: "Robin Test", email: "Robin@Example.test", systems: ["slack"] };

test("Add employee creates the login and writes the profile from the form", async () => {
  const { status, json } = await submit({
    ...ROBIN,
    preferred_name: "Rob",
    phone: "555-0100",
    pay_type: "hourly",
    pay_rate: 16,
    start_date: "2026-10-01",
  });
  assert.equal(status, 200);
  const user = db.authUsers.find((u) => u.email === "robin@example.test");
  assert.ok(user, "auth user created");
  const rec = json.record!;
  assert.equal(rec.employee_id, user.id);
  assert.deepEqual(
    rec.steps.map((s) => [s.key, s.status]),
    [
      ["withers_time_invite", "done"],
      ["slack_invite", "pending"],
      ["yolink_share", "pending"],
    ],
  );
  const p = profile(user.id as string);
  assert.equal(p.full_name, "Robin Test");
  assert.equal(p.preferred_name, "Rob");
  assert.equal(p.start_date, "2026-10-01");
  assert.equal(p.pay_type, "hourly");
  assert.equal(p.hourly_rate, 16);
  assert.equal(p.phone, "555-0100");
  assert.equal(p.role, "employee");
  assert.equal(p.active, true);
});

test("a name and an email are enough to add someone, as before", async () => {
  const { json } = await submit({ ...ROBIN, phone: "", pay_rate: "", start_date: "", preferred_name: "" });
  assert.equal(step(json.record!, "withers_time_invite").status, "done");
});

test("with a starter password set, a new person's account is ready to use and no email goes out", async () => {
  process.env.STARTER_PASSWORD = "starter-for-tests";
  process.env.RESEND_API_KEY = "test-resend-key";
  const { json } = await submit(ROBIN);
  const user = db.authUsers.find((u) => u.email === "robin@example.test")!;
  assert.equal(user.password, "starter-for-tests");
  assert.ok(user.email_confirmed_at);
  assert.deepEqual(db.outbox, []);
  const { result } = step(json.record!, "withers_time_invite");
  assert.match(result ?? "", /robin@example\.test and the starter password/);
  assert.doesNotMatch(JSON.stringify(db.rows("staff_lifecycle_steps")), /starter-for-tests/);
});

test("a starter password the login service refuses fails the first step, says why, and adds nobody", async () => {
  process.env.STARTER_PASSWORD = "short";
  const people = db.rows("profiles").length;
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    if (new URL(req.url).pathname === "/auth/v1/admin/users" && req.method === "POST")
      return new Response(JSON.stringify({ code: 422, error_code: "weak_password", msg: "Password should be at least 6 characters." }), {
        status: 422,
        headers: { "content-type": "application/json" },
      });
    return real(input, init);
  }) as typeof fetch;
  const { json } = await submit(ROBIN);
  const account = step(json.record!, "withers_time_invite");
  assert.equal(account.status, "failed");
  assert.equal(account.result, "Password should be at least 6 characters.");
  assert.equal(json.record!.employee_id, null);
  assert.equal(db.rows("profiles").length, people);
});

test("adding a former employee again emails a link, lifts the block and puts them back on the list", async () => {
  process.env.STARTER_PASSWORD = "starter-for-tests";
  process.env.RESEND_API_KEY = "test-resend-key";
  const gone = await offboardSam({ block_when: "now" });
  await tick(gone.json.record!.id, "final_pay");
  const { json } = await submit({ kind: "onboarding", legal_name: "Sam Lee", email: "sam@example.test", systems: [] });
  assert.equal(json.record!.employee_id, SAM);
  assert.equal(authUser(SAM).password, undefined); // their own password is not replaced
  assert.equal(authUser(SAM).banned_until, null);
  assert.deepEqual([profile(SAM).active, profile(SAM).archived_at, profile(SAM).last_day], [true, null, null]);
  assert.equal(db.outbox.length, 1);
});

const addSamBack = (extra: Record<string, unknown> = {}) =>
  submit({ kind: "onboarding", legal_name: "Sam Lee", email: "sam@example.test", systems: [], ...extra });

// The form starts on Hourly and always sends it; pay left alone is Hourly with an empty rate.
test("adding a salaried person back with pay left alone keeps them salaried", async () => {
  process.env.RESEND_API_KEY = "test-resend-key";
  profile(SAM).pay_type = "salaried";
  const { json } = await addSamBack({ pay_type: "hourly", pay_rate: "" });
  assert.equal(step(json.record!, "withers_time_invite").status, "done");
  assert.equal(profile(SAM).pay_type, "salaried");
});

test("adding a salaried person back with an hourly rate makes them hourly at that rate", async () => {
  process.env.RESEND_API_KEY = "test-resend-key";
  profile(SAM).pay_type = "salaried";
  await addSamBack({ pay_type: "hourly", pay_rate: "17" });
  assert.deepEqual([profile(SAM).pay_type, profile(SAM).hourly_rate], ["hourly", 17]);
});

test("a new person added with pay left alone is hourly", async () => {
  const { json } = await submit({ ...ROBIN, pay_type: "hourly", pay_rate: "" });
  assert.equal(profile(json.record!.employee_id!).pay_type, "hourly");
});

test("adding someone back before their last day stops the offboarding, so nobody blocks them that night", async () => {
  process.env.RESEND_API_KEY = "test-resend-key";
  const gone = await at(BEFORE, () => offboardSam());
  await at("2026-09-12T15:00:00Z", addSamBack);
  assert.equal(db.rows("staff_lifecycle").find((r) => r.id === gone.json.record!.id)!.status, "cancelled");
  assert.deepEqual(await runDueOffboardings(LAST_NIGHT), { errors: [] });
  assert.equal(authUser(SAM).ban_duration, undefined);
  assert.equal(profile(SAM).active, true);
});

test("adding someone back after the block but before final pay keeps them on the list when final pay is ticked", async () => {
  process.env.RESEND_API_KEY = "test-resend-key";
  const gone = await offboardSam({ block_when: "now" });
  await addSamBack();
  await tick(gone.json.record!.id, "final_pay");
  assert.equal(profile(SAM).active, true);
  assert.equal(profile(SAM).archived_at, null);
});

test("adding someone back stops only their open offboarding: a finished one stays done, and other checklists stay open", async () => {
  process.env.RESEND_API_KEY = "test-resend-key";
  const status = (id: number) => db.rows("staff_lifecycle").find((r) => r.id === id)!.status;
  const finished = (await offboardSam({ block_when: "now" })).json.record!;
  for (const s of finished.steps.filter((x) => x.mode !== "auto")) await tick(finished.id, s.key);
  assert.equal(status(finished.id), "done");
  const kit = await submit({ kind: "offboarding", employee_id: KIT, last_day: "2026-09-15", reason: "Quit", block_when: "hold" });
  const firstReturn = await addSamBack();
  const secondReturn = await addSamBack();
  assert.equal(status(finished.id), "done");
  assert.equal(status(kit.json.record!.id), "open");
  assert.equal(status(firstReturn.json.record!.id), "open");
  assert.equal(status(secondReturn.json.record!.id), "open");
});

test("adding someone back whose offboarding cannot be stopped fails, says so and leaves them blocked; Try again finishes it", async () => {
  process.env.RESEND_API_KEY = "test-resend-key";
  const gone = await offboardSam({ block_when: "now" });
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    if (new URL(req.url).pathname === "/rest/v1/staff_lifecycle" && req.method === "PATCH")
      return new Response(JSON.stringify({ message: "timeout" }), { status: 500, headers: { "content-type": "application/json" } });
    return real(input, init);
  }) as typeof fetch;
  const back = (await addSamBack()).json.record!;
  globalThis.fetch = real;
  assert.equal(step(back, "withers_time_invite").status, "failed");
  assert.equal(step(back, "withers_time_invite").result, "Their open offboarding could not be stopped: timeout");
  assert.ok(authUser(SAM).banned_until);
  assert.equal(profile(SAM).last_day, "2026-09-15");

  const retried = (await runRecord(back.id)).json.record!;
  assert.equal(step(retried, "withers_time_invite").status, "done");
  assert.equal(authUser(SAM).banned_until, null);
  await tick(gone.json.record!.id, "final_pay");
  assert.equal(profile(SAM).active, true);
});

test("an owner's salary for a new hire is recorded from their first day; a manager is refused", async () => {
  const salaried = { ...ROBIN, pay_type: "salaried", annual_salary: 50000, start_date: "2026-10-01" };
  const refused = await submit(salaried);
  assert.equal(refused.status, 403);
  assert.equal(refused.json.error, "Only an owner can set a salary.");
  assert.deepEqual(db.rows("staff_lifecycle"), []);

  addOwners();
  db.signIn(OWNER);
  const { json } = await submit(salaried);
  assert.equal(step(json.record!, "salary_record").status, "done");
  const [row] = db.rows("profile_salaries");
  assert.deepEqual(
    [row.profile_id, row.annual_salary, row.effective_from, row.review_by, row.recorded_by],
    [json.record!.employee_id, 50000, "2026-10-01", "2027-10-01", OWNER],
  );
  assert.equal(profile(json.record!.employee_id!).pay_type, "salaried");
});

test("a salary with no first day worked starts on the shop's today, not UTC's", async () => {
  addOwners();
  db.signIn(OWNER);
  // 10pm on September 30 in Philadelphia; already October 1 in UTC.
  const { json } = await at("2026-10-01T02:00:00Z", () => submit({ ...ROBIN, pay_type: "salaried", annual_salary: 50000 }));
  assert.equal(step(json.record!, "salary_record").status, "done");
  assert.equal(db.rows("profile_salaries")[0].effective_from, "2026-09-30");
});

test("a salary that will not save fails its own step, and Try again saves it without a second account", async () => {
  addOwners();
  db.signIn(OWNER);
  db.missingTables = ["profile_salaries"];
  const { json } = await submit({ ...ROBIN, pay_type: "salaried", annual_salary: 50000 });
  assert.equal(step(json.record!, "withers_time_invite").status, "done");
  assert.equal(step(json.record!, "salary_record").status, "failed");

  db.missingTables = [];
  const users = db.authUsers.length;
  const retried = (await runRecord(json.record!.id)).json.record!;
  assert.equal(step(retried, "salary_record").status, "done");
  assert.equal(db.authUsers.length, users);
});

test("an invite the login service refuses fails the first step and leaves the record without a person", async () => {
  const { json } = await submit({ kind: "onboarding", legal_name: "Sam Again", email: "sam@example.test", systems: [] });
  const rec = json.record!;
  assert.equal(step(rec, "withers_time_invite").status, "failed");
  assert.match(step(rec, "withers_time_invite").result ?? "", /already been registered/);
  assert.equal(rec.employee_id, null);
  assert.equal(rec.status, "open");
});

test("a re-invite of someone with no login is refused", async () => {
  const { status, json } = await submit({ kind: "reinvite", employee_id: "00000000-0000-0000-0000-0000000000ff" });
  assert.equal(status, 400);
  assert.equal(json.error, "No such team member");
  assert.deepEqual(db.rows("staff_lifecycle"), []);
});

test("a re-invite with nobody picked is refused before anything is written", async () => {
  const { status, json } = await submit({ kind: "reinvite", legal_name: "Kit Doe" });
  assert.equal(status, 400);
  assert.equal(json.error, "Pick the person");
  assert.deepEqual(db.rows("staff_lifecycle"), []);
});

// Re-invite (docs/staffing.md, "Re-invite" and the email-sender paragraph): the
// sign-in link goes to an existing account, which only the Resend path can reach.
const reinviteKit = () => submit({ kind: "reinvite", employee_id: KIT, legal_name: "Kit Doe" });

test("a re-invite with Resend set emails the existing person a link that works and reactivates their profile", async () => {
  process.env.RESEND_API_KEY = "test-resend-key";
  profile(KIT).active = false;
  const { status, json } = await reinviteKit();
  assert.equal(status, 200);
  const rec = json.record!;
  assert.equal(step(rec, "withers_time_invite").status, "done");
  assert.equal(step(rec, "withers_time_invite").result, "Sign-in link emailed to kit@example.test. It works once, for 7 days.");
  assert.equal(rec.employee_id, KIT);
  assert.equal(profile(KIT).active, true);
  assert.equal(db.authUsers.length, 3); // no second account
  assert.equal(db.outbox.length, 1);
  assert.equal(db.outbox[0].to, "kit@example.test");
  const token = db.outbox[0].text.match(/\/auth\/invite\?t=(\S+)\n/)![1];
  assert.deepEqual(await readInvite(token, createClient()), { email: "kit@example.test", full_name: "Kit Doe" });
});

test("an invite Supabase sends says the redirect URL has to be allowed", async () => {
  const { json } = await submit({ kind: "onboarding", legal_name: "Riley Test", email: "riley@example.test", systems: [] });
  assert.equal(
    step(json.record!, "withers_time_invite").result,
    "Sign-in link emailed to riley@example.test. It works once, for about an hour. Sent by Supabase; needs the redirect URL allowed in Supabase Auth settings.",
  );
});

test("a re-invite without Resend is refused for an existing account and leaves the profile inactive", async () => {
  profile(KIT).active = false;
  const { status, json } = await reinviteKit();
  assert.equal(status, 200);
  const inv = step(json.record!, "withers_time_invite");
  assert.equal(inv.status, "failed");
  assert.match(inv.result ?? "", /already been registered/);
  assert.equal(profile(KIT).active, false);
  assert.deepEqual(db.outbox, []);
});

test("a re-invite Resend refuses fails the step and leaves the profile inactive", async () => {
  process.env.RESEND_API_KEY = "test-resend-key";
  db.resendStatus = 422;
  profile(KIT).active = false;
  const { json } = await reinviteKit();
  const inv = step(json.record!, "withers_time_invite");
  assert.equal(inv.status, "failed");
  assert.equal(inv.result, "Invite email could not be sent (Resend rejected it).");
  assert.equal(profile(KIT).active, false);
});

// ---- re-inviting an offboarded person (#329) ---------------------------------------

test("re-inviting an offboarded person lifts their login ban and reactivates the profile", async () => {
  process.env.RESEND_API_KEY = "test-resend-key";
  await tick((await offboardSam({ block_when: "now" })).json.record!.id, "final_pay");
  assert.ok(authUser(SAM).banned_until); // banned by the offboarding
  assert.equal(profile(SAM).active, false);

  const { status, json } = await submit({ kind: "reinvite", employee_id: SAM, legal_name: "Sam Lee" });
  assert.equal(status, 200);
  assert.equal(step(json.record!, "withers_time_invite").status, "done");
  assert.equal(profile(SAM).active, true);
  assert.equal(authUser(SAM).banned_until, null);
});

// An account with no ban in force needs no auth update, so an auth admin outage
// cannot fail its re-invite.
test("re-inviting someone who is not banned succeeds even when the auth admin cannot update logins", async () => {
  process.env.RESEND_API_KEY = "test-resend-key";
  profile(KIT).active = false;
  db.authUpdateError = "auth admin down";
  const { json } = await reinviteKit();
  assert.equal(step(json.record!, "withers_time_invite").status, "done");
  assert.equal(profile(KIT).active, true);
});

test("re-inviting someone whose ban has already run out succeeds even when the auth admin cannot update logins", async () => {
  process.env.RESEND_API_KEY = "test-resend-key";
  profile(KIT).active = false;
  authUser(KIT).banned_until = "2000-01-01T00:00:00.000Z";
  db.authUpdateError = "auth admin down";
  const { json } = await reinviteKit();
  assert.equal(step(json.record!, "withers_time_invite").status, "done");
  assert.equal(profile(KIT).active, true);
});

test("a re-invite whose ban lift fails reports it, leaves the step failed and the login still banned", async () => {
  process.env.RESEND_API_KEY = "test-resend-key";
  authUser(KIT).banned_until = "2999-01-01T00:00:00.000Z";
  db.authUpdateError = "auth admin down";
  const { json } = await reinviteKit();
  const inv = step(json.record!, "withers_time_invite");
  assert.equal(inv.status, "failed");
  assert.match(inv.result ?? "", /login ban could not be lifted: .*auth admin down/);
  assert.equal(authUser(KIT).banned_until, "2999-01-01T00:00:00.000Z");
});

test("a re-invite that fails before reactivating the profile leaves the login ban in force", async () => {
  process.env.RESEND_API_KEY = "test-resend-key";
  db.resendStatus = 422;
  profile(KIT).active = false;
  authUser(KIT).banned_until = "2999-01-01T00:00:00.000Z";
  const { json } = await reinviteKit();
  assert.equal(step(json.record!, "withers_time_invite").status, "failed");
  assert.equal(profile(KIT).active, false);
  assert.equal(authUser(KIT).banned_until, "2999-01-01T00:00:00.000Z");
});

// ---- steps done by hand -------------------------------------------------------------

async function addRobin(systems: string[]) {
  const { json } = await submit({ ...ROBIN, systems });
  // The one step every new hire has besides the systems asked for.
  await tick(json.record!.id, "yolink_share", { skipped: true });
  return json.record!;
}

test("QuickBooks and Workforce done by hand write the QuickBooks id and has_workforce, and the record closes when nothing is left", async () => {
  const rec = await addRobin(["qbo"]);
  const who = rec.employee_id!;

  const a = await tick(rec.id, "qbo_create_employee", { qbo_employee_id: " 77 " });
  assert.equal(a.status, 200);
  assert.equal(profile(who).qbo_employee_id, "77");
  assert.equal(step(a.json.record!, "qbo_create_employee").result, "QuickBooks id 77");

  await tick(rec.id, "qbo_invite_workforce", { skipped: true, note: "sent from QBO directly" });
  const b = await tick(rec.id, "workforce_completed");
  assert.equal(profile(who).has_workforce, true);
  assert.equal(step(b.json.record!, "qbo_invite_workforce").status, "skipped");
  assert.equal(b.json.record!.status, "done");

  const reopened = await tick(rec.id, "workforce_completed", { reopen: true });
  assert.equal(step(reopened.json.record!, "workforce_completed").status, "pending");
  assert.equal(reopened.json.record!.status, "open");
});

// The checklist shows who finished each step.
test("a finished step records who finished it, not who opened the record; a failed one records nobody", async () => {
  db.rpc = {}; // the sign-in block fails: migration 44's function is missing
  const { json } = await offboardSam({ systems: [], block_when: "now" });
  assert.equal(step(json.record!, "shifts_release").completed_by, MANAGER);
  assert.equal(step(json.record!, "sign_in_block").status, "failed");
  assert.equal(step(json.record!, "sign_in_block").completed_by, null);

  const LEAD = "00000000-0000-0000-0000-00000000000e"; // a second manager
  db.rows("profiles").push({ id: LEAD, role: "manager", active: true, full_name: "Lee Lead" });
  db.signIn(LEAD);
  const paid = await tick(json.record!.id, "final_pay", { note: "paid through the 15th" });
  assert.equal(step(paid.json.record!, "final_pay").completed_by, LEAD);
});

test("a skipped step applies no side effect", async () => {
  const rec = await addRobin(["qbo"]);
  await tick(rec.id, "qbo_create_employee", { skipped: true, qbo_employee_id: "77" });
  await tick(rec.id, "qbo_invite_workforce", { skipped: true });
  await tick(rec.id, "workforce_completed", { skipped: true });
  assert.equal(profile(rec.employee_id!).qbo_employee_id, undefined);
  assert.equal(profile(rec.employee_id!).has_workforce, undefined);
});

test("a QuickBooks id that can't be one is refused and the step stays open", async () => {
  const rec = await addRobin(["qbo"]);
  const bad = await tick(rec.id, "qbo_create_employee", { qbo_employee_id: "robin@example.test" });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error ?? "", /not an email address/);
  assert.equal(profile(rec.employee_id!).qbo_employee_id, undefined);
});

test("a step key the record does not have is refused", async () => {
  const rec = await addRobin([]);
  const res = await tick(rec.id, "final_pay");
  assert.equal(res.status, 400);
  assert.equal(res.json.error, "No such step");
});

test("cancelling a record that does not exist is 404, and a non-numeric id is 400 on every record route", async () => {
  const missing = await setStatus(999, "cancelled");
  assert.equal(missing.status, 404);
  assert.equal(missing.json.error, "No such record");
  const res = await record.PATCH(
    new Request("http://time.test/api/staffing/abc", { method: "PATCH", body: JSON.stringify({ status: "cancelled" }) }),
    { params: { id: "abc" } },
  );
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as { error: string }).error, "Bad id");
  const ran = await run.POST(new Request("http://time.test/api/staffing/abc/run", { method: "POST" }), {
    params: { id: "abc" },
  });
  assert.equal(ran.status, 400);
  assert.equal(((await ran.json()) as { error: string }).error, "Bad id");
  const ticked = await steps.PATCH(
    new Request("http://time.test/api/staffing/abc/steps/final_pay", { method: "PATCH", body: "{}" }),
    { params: { id: "abc", key: "final_pay" } },
  );
  assert.equal(ticked.status, 400);
  assert.equal(((await ticked.json()) as { error: string }).error, "Bad id");
});

test("a staffing form that is not JSON is refused before anything is written", async () => {
  const res = await create.POST(new Request("http://time.test/api/staffing", { method: "POST", body: "{not json" }), {
    params: {},
  });
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as { error: string }).error, "Bad JSON");
  assert.deepEqual(db.rows("staff_lifecycle"), []);
});

test("an automatic step cannot be ticked or reopened by hand; an unknown record is 404", async () => {
  const rec = await addRobin([]);
  const ticked = await tick(rec.id, "withers_time_invite");
  assert.equal(ticked.status, 400);
  assert.equal(ticked.json.error, "That step runs automatically; use Run");
  const reopened = await tick(rec.id, "withers_time_invite", { reopen: true });
  assert.equal(reopened.status, 400);
  assert.equal(reopened.json.error, "Automatic steps are re-run, not reopened");
  assert.equal((await tick(999, "final_pay")).status, 404);
  assert.equal((await runRecord(999)).status, 404);
});

// ---- the Team page's list of records ------------------------------------------------

test("the Team page lists records newest first, each with its own steps in checklist order", async () => {
  const { listLifecycles } = await loadAppModule<{
    listLifecycles: (c: unknown, o?: { limit?: number }) => Promise<Rec[]>;
  }>("lib/staffing/execute.ts");
  const { createClient } = await loadAppModule<{ createClient: () => unknown }>("lib/supabase/server.ts");
  const older = (await offboardSam({ last_day: "2999-12-31" })).json.record!;
  const newer = await addRobin([]);
  db.rows("staff_lifecycle").find((r) => r.id === older.id)!.created_at = "2026-09-01T12:00:00Z";
  db.rows("staff_lifecycle").find((r) => r.id === newer.id)!.created_at = "2026-09-02T12:00:00Z";

  const listed = await listLifecycles(createClient());
  assert.deepEqual(
    listed.map((r) => r.id),
    [newer.id, older.id],
  );
  assert.deepEqual(listed[0].steps.map((s) => s.key), ["withers_time_invite", "yolink_share"]);
  assert.deepEqual(
    listed[1].steps.map((s) => s.key).slice(0, 4),
    ["shifts_release", "sign_in_block", "handover", "papers"],
  );
  assert.deepEqual((await listLifecycles(createClient(), { limit: 1 })).map((r) => r.id), [newer.id]);
});

test("the Team page still opens when the checklists cannot be read, and says so", async (t) => {
  const { default: TeamPage } = await loadAppModule<{ default: () => Promise<ReactElement> }>("app/team/page.tsx");
  const router = { refresh() {}, push() {}, replace() {}, back() {}, forward() {}, prefetch() {} };
  const page = async () =>
    renderToStaticMarkup(
      createElement(AppRouterContext.Provider, { value: router }, createElement(PathnameContext.Provider, { value: "/team" }, await TeamPage())),
    );
  await offboardSam({ last_day: "2999-12-31" });
  assert.match(await page(), /Leaving 1 of 15/); // 13 steps, and two more for a manager's Google account

  t.mock.method(console, "error", () => {}); // the page logs the failed read
  db.missingTables.push("staff_lifecycle");
  const html = await page();
  assert.match(html, /Checklists didn(&#x27;|')t load/);
  assert.match(html, /value="Sam Lee"/);
});

// ---- POST /api/profiles, which shares lib/team.ts with the invite step ----------------

test("POST /api/profiles still invites and writes the profile", async () => {
  const res = await post(profiles.POST, "/api/profiles", {
    email: " Jo@Example.test ",
    full_name: "Jo Test",
    role: "manager",
    hourly_rate: 18,
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { user_id: string; email: string; delivery: string };
  assert.equal(body.email, "jo@example.test");
  assert.equal(body.delivery, "supabase");
  const p = profile(body.user_id);
  assert.equal(p.full_name, "Jo Test");
  assert.equal(p.role, "manager");
  assert.equal(p.hourly_rate, 18);
  assert.equal(p.active, true);
});

test("POST /api/profiles refuses an email in the name box before inviting anyone", async () => {
  const res = await post(profiles.POST, "/api/profiles", { email: "jo@example.test", full_name: "jo@example.test" });
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as { error: string }).error, "Enter the person's name, not their email address.");
  assert.equal(db.authUsers.some((u) => u.email === "jo@example.test"), false);
});

test("POST /api/profiles refuses an address with no @ before inviting anyone", async () => {
  const res = await post(profiles.POST, "/api/profiles", { email: "jo", full_name: "Jo Test" });
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as { error: string }).error, "Valid email required");
  assert.deepEqual(db.authUsers.map((u) => u.email), ["manager@example.test", "sam@example.test", "kit@example.test"]);
});

// ---- owners (migration 42): the same rule as the rest of the Team page ----------------
//
// Every staffing write goes through the service role, which the database's
// owner guard trusts, so the routes ask canEditProfile / canAssignRole
// (lib/roles.ts) themselves: only an owner may offboard or re-invite an
// owner, or give the owner role. Owners pass every manager gate.

const OWNER = "00000000-0000-0000-0000-0000000000a1";
const OTHER_OWNER = "00000000-0000-0000-0000-0000000000a2";

function addOwners() {
  db.rows("profiles").push(
    { id: OWNER, role: "owner", active: false, full_name: "Owner One" },
    { id: OTHER_OWNER, role: "owner", active: false, full_name: "Owner Two" },
  );
  db.authUsers.push(
    { id: OWNER, email: "owner-one@example.test" },
    { id: OTHER_OWNER, email: "owner-two@example.test" },
  );
}
const offboardOtherOwner = (extra: Record<string, unknown> = {}) =>
  submit({ kind: "offboarding", employee_id: OTHER_OWNER, last_day: "2026-09-15", reason: "Quit", ...extra });

test("a manager cannot reopen an owner's cancelled offboarding, so the five-minute check never blocks them", async () => {
  addOwners();
  db.signIn(OWNER);
  const id = (await at(BEFORE, () => offboardOtherOwner())).json.record!.id;
  assert.equal((await setStatus(id, "cancelled")).status, 200);
  db.signIn(MANAGER);
  const res = await setStatus(id, "open");
  assert.equal(res.status, 400);
  assert.match(res.json.error ?? "", /Only an owner/);
  await runDueOffboardings(LAST_NIGHT);
  assert.equal(authUser(OTHER_OWNER).ban_duration, undefined);
});

test("an owner can stop and reopen another owner's offboarding, and the five-minute check then blocks them", async () => {
  addOwners();
  db.signIn(OWNER);
  const id = (await at(BEFORE, () => offboardOtherOwner())).json.record!.id;
  assert.equal((await setStatus(id, "cancelled")).json.record!.status, "cancelled");
  assert.equal((await setStatus(id, "open")).json.record!.status, "open");
  await runDueOffboardings(LAST_NIGHT);
  assert.equal(authUser(OTHER_OWNER).ban_duration, "876000h");
});

test("a manager cannot stop an owner's offboarding: it stays open, and they are told why", async () => {
  addOwners();
  db.signIn(OWNER);
  const id = (await at(BEFORE, () => offboardOtherOwner())).json.record!.id;
  db.signIn(MANAGER);
  const res = await setStatus(id, "cancelled");
  assert.equal(res.status, 400);
  assert.match(res.json.error ?? "", /Only an owner/);
  assert.equal(db.rows("staff_lifecycle").find((r) => r.id === id)!.status, "open");
});

test("a manager cannot untick a step on an owner's offboarding; an owner can", async () => {
  addOwners();
  db.signIn(OWNER);
  const id = (await at(BEFORE, () => offboardOtherOwner())).json.record!.id;
  await at(BEFORE, () => tick(id, "handover"));
  db.signIn(MANAGER);
  const refused = await tick(id, "handover", { reopen: true });
  assert.equal(refused.status, 400);
  assert.match(refused.json.error ?? "", /Only an owner/);
  assert.equal(db.rows("staff_lifecycle_steps").find((s) => s.lifecycle_id === id && s.key === "handover")!.status, "done");

  db.signIn(OWNER);
  assert.equal(step((await tick(id, "handover", { reopen: true })).json.record!, "handover").status, "pending");
});

test("a manager cannot offboard an owner: refused before a record exists, and the login is untouched", async () => {
  addOwners();
  const { status, json } = await offboardOtherOwner();
  assert.equal(status, 403);
  assert.equal(json.error, "Only an owner can change an owner's account or give someone the owner role.");
  assert.deepEqual(db.rows("staff_lifecycle"), []);
  assert.equal(authUser(OTHER_OWNER).ban_duration, undefined);
  assert.deepEqual(revoked, []);
  assert.equal(profile(OTHER_OWNER).role, "owner");
});

test("an owner passes the manager gate: offboards a manager and the other owner", async () => {
  addOwners();
  db.signIn(OWNER);
  const sam = await offboardSam({ block_when: "now" });
  assert.equal(sam.status, 200);
  assert.equal(authUser(SAM).ban_duration, "876000h");

  const other = await offboardOtherOwner({ block_when: "now" });
  assert.equal(other.status, 200);
  assert.equal(authUser(OTHER_OWNER).ban_duration, "876000h");
  assert.equal(profile(OTHER_OWNER).role, "employee");
});

test("Run on an owner's offboarding refuses a manager, whoever created it, and changes nothing", async () => {
  addOwners();
  db.signIn(OWNER);
  db.authUpdateError = "auth admin down"; // leaves the block to be run again
  const { json } = await offboardOtherOwner({ block_when: "now" });
  assert.equal(step(json.record!, "sign_in_block").status, "failed");
  db.authUpdateError = null;

  db.signIn(MANAGER);
  const ran = await runRecord(json.record!.id);
  assert.equal(ran.status, 200);
  const ban = step(ran.json.record!, "sign_in_block");
  assert.equal(ban.status, "failed");
  assert.equal(ban.result, "Only an owner can change an owner's account or give someone the owner role.");
  assert.equal(authUser(OTHER_OWNER).ban_duration, undefined);
  assert.deepEqual(revoked, []);
  assert.equal(profile(OTHER_OWNER).role, "owner");

  db.signIn(OWNER);
  const retried = await runRecord(json.record!.id);
  assert.equal(step(retried.json.record!, "sign_in_block").status, "done");
  assert.equal(authUser(OTHER_OWNER).ban_duration, "876000h");
});

test("a manager cannot tick off a step on an owner's record", async () => {
  addOwners();
  db.signIn(OWNER);
  const { json } = await offboardOtherOwner({ last_day: "2999-12-31" });

  db.signIn(MANAGER);
  const r = await tick(json.record!.id, "final_pay", { note: "paid" });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, "Only an owner can change an owner's account or give someone the owner role.");
  assert.equal(db.rows("staff_lifecycle_steps").find((s) => s.lifecycle_id === json.record!.id && s.key === "final_pay")!.status, "pending");
});

test("a manager cannot re-invite an owner: refused before a record exists or a link is sent", async () => {
  addOwners();
  process.env.RESEND_API_KEY = "test-resend-key";
  const { status, json } = await submit({ kind: "reinvite", employee_id: OTHER_OWNER, legal_name: "Owner Two", role: "employee" });
  assert.equal(status, 403);
  assert.equal(json.error, "Only an owner can change an owner's account or give someone the owner role.");
  assert.deepEqual(db.rows("staff_lifecycle"), []);
  assert.deepEqual(db.outbox, []);
  assert.equal(profile(OTHER_OWNER).active, false);
});

test("a manager cannot add someone as an owner; an owner can", async () => {
  const refused = await submit({ kind: "onboarding", legal_name: "Robin Test", email: "robin@example.test", role: "owner", systems: [] });
  assert.equal(refused.status, 403);
  assert.deepEqual(db.rows("staff_lifecycle"), []);
  assert.equal(db.authUsers.some((u) => u.email === "robin@example.test"), false);

  addOwners();
  db.signIn(OWNER);
  const ok = await submit({ kind: "onboarding", legal_name: "Robin Test", email: "robin@example.test", role: "owner", systems: [] });
  assert.equal(ok.status, 200);
  assert.equal(step(ok.json.record!, "withers_time_invite").status, "done");
  assert.equal(profile(ok.json.record!.employee_id!).role, "owner");
});

test("Add employee with an owner's email is refused for a manager before any link is sent", async () => {
  addOwners();
  process.env.RESEND_API_KEY = "test-resend-key";
  const { json } = await submit({ kind: "onboarding", legal_name: "Someone", email: "Owner-Two@example.test", systems: [] });
  const inv = step(json.record!, "withers_time_invite");
  assert.equal(inv.status, "failed");
  assert.equal(inv.result, "Only an owner can change an owner's account or give someone the owner role.");
  assert.deepEqual(db.outbox, []);
  assert.equal(profile(OTHER_OWNER).role, "owner");
  assert.equal(profile(OTHER_OWNER).active, false);
});

// The owner check reads the person's role before anything is written. When
// that read fails, the form is refused with the database's error: a manager
// never acts on someone whose role nobody could see.
function failRoleReads() {
  const fake = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (
      url.pathname === "/rest/v1/profiles" &&
      req.method === "GET" &&
      url.searchParams.get("select") === "role" &&
      req.headers.get("authorization") === `Bearer ${SERVICE_KEY}`
    ) {
      return new Response(
        JSON.stringify({ code: "57014", details: null, hint: null, message: "canceling statement due to statement timeout" }),
        { status: 500, headers: { "content-type": "application/json" } },
      );
    }
    return fake(input, init);
  }) as typeof fetch;
}

test("an offboarding whose owner check cannot read the person's role is refused, and nobody's access changes", async () => {
  failRoleReads();
  const { status, json } = await offboardSam({ block_when: "now" });
  assert.equal(status, 403);
  assert.equal(json.error, "canceling statement due to statement timeout");
  assert.deepEqual(db.rows("staff_lifecycle"), []);
  assert.equal(authUser(SAM).ban_duration, undefined);
  assert.deepEqual(revoked, []);
  assert.equal(profile(SAM).active, true);
});

test("a re-invite whose owner check cannot read the person's role is refused before a link is sent", async () => {
  process.env.RESEND_API_KEY = "test-resend-key";
  failRoleReads();
  const { status, json } = await submit({ kind: "reinvite", employee_id: KIT, legal_name: "Kit Doe" });
  assert.equal(status, 403);
  assert.equal(json.error, "canceling statement due to statement timeout");
  assert.deepEqual(db.rows("staff_lifecycle"), []);
  assert.deepEqual(db.outbox, []);
});

test("Block now whose owner check cannot read the person's role says why, and the block stays held", async () => {
  const id = (await offboardSam({ block_when: "hold" })).json.record!.id;
  const real = globalThis.fetch;
  failRoleReads();
  const release = () =>
    run.POST(new Request(`http://time.test/api/staffing/${id}/run`, { method: "POST", body: JSON.stringify({ release: "sign_in_block" }) }), { params: { id: String(id) } });
  const res = await release();
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "canceling statement due to statement timeout");
  globalThis.fetch = real;
  await runDueOffboardings(new Date("2999-01-01T00:00:00Z"));
  assert.equal(authUser(SAM).ban_duration, undefined);
  assert.equal((await release()).status, 200);
  assert.equal(authUser(SAM).ban_duration, "876000h");
});

test("stopping, reopening or unticking is refused when the person's role cannot be read, and the checklist is unchanged", async () => {
  const id = (await at(BEFORE, () => offboardSam())).json.record!.id;
  await at(BEFORE, () => tick(id, "handover"));
  failRoleReads();
  for (const refused of [await setStatus(id, "cancelled"), await setStatus(id, "open"), await tick(id, "handover", { reopen: true })]) {
    assert.equal(refused.status, 400);
    assert.equal(refused.json.error, "canceling statement due to statement timeout");
  }
  assert.equal(db.rows("staff_lifecycle").find((r) => r.id === id)!.status, "open");
  assert.equal(db.rows("staff_lifecycle_steps").find((s) => s.lifecycle_id === id && s.key === "handover")!.status, "done");
});
