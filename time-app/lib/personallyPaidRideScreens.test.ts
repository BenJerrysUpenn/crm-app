// The two screens of a ride a staff member paid for themselves (the owner,
// 2026-12-24): the form's "Uber or Lyft (I paid)" and the Approver's card,
// rendered into a DOM (happy-dom), fetch answered here. The routes behind them
// are in personallyPaidRides.test.ts. Invented people.
//
//   npm test

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { Window } from "happy-dom";

import { loadAppModule } from "./testing/fakeSupabase.ts";
import { reimbursementCents } from "./reimbursements/money.ts";

// A browser for React to render into, set before react-dom loads.
const browser = new Window({ url: "http://time.localhost/reimbursements" });
for (const key of ["window", "self", "document", "navigator", "localStorage", "Node", "HTMLElement", "Event", "getComputedStyle", "MutationObserver"]) {
  Object.defineProperty(globalThis, key, { value: (browser as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
}
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const require = createRequire(import.meta.url);
const React = require("react") as typeof import("react");
const { act } = React as unknown as { act: (fn: () => void | Promise<void>) => Promise<void> };
const { createRoot } = require("react-dom/client") as typeof import("react-dom/client");
const { AppRouterContext } = require("next/dist/shared/lib/app-router-context.shared-runtime") as { AppRouterContext: React.Context<unknown> };

// The browser's Supabase client uploads through the fetch answered below (sentBy).
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
// Its sign-in channel between tabs would keep the test process running.
delete (globalThis as Record<string, unknown>).BroadcastChannel;

type Component = { default: (p: Record<string, unknown>) => React.ReactElement };
const { default: ReimbursementForm } = await loadAppModule<Component>("components/reimbursements/ReimbursementForm.tsx");
const { default: ReimbursementQueue } = await loadAppModule<Component>("components/finance/ReimbursementQueue.tsx");

after(() => browser.happyDOM.close());

const RATES = [{ starts_on: "2026-07-01", cents_per_mile: 76 }];
const RECEIPT = "p-rider/receipts/1-ride.jpg";

/** A Submitted $18.34 ride with its Receipt, as the pages load it. */
function saved() {
  const r = {
    id: 1, profile_id: "p-rider", reason_kind: "errands", deal_id: null, event_label: null, event_date: null, reason_note: "Restaurant Depot",
    trip_date: "2026-12-23", mileage_mode: "ride", miles: 0, stops: null, start_at_store: null, end_at_store: null, route_legs: null,
    tolls_cents: 0, parking_cents: 0, ride_fare_cents: 1834, mileage_cents_override: null, receipt_paths: [RECEIPT], no_receipt_confirmed: false,
    status: "submitted", rejection_reason: null, decided_by: null, decided_at: null, paid_on: null, paid_by: null, receipts_emailed_at: null,
    submitted_at: "2026-12-23T00:00:00Z", created_at: "2026-12-23T00:00:00Z", updated_at: "2026-12-23T00:00:00Z",
    mileage_cap: null, adjustments: [], before_adjustments: null,
  };
  return { ...r, amounts: reimbursementCents(r, RATES) };
}

async function mount(component: (p: Record<string, unknown>) => React.ReactElement, props: Record<string, unknown>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const router = { refresh() {}, push() {}, replace() {}, back() {}, forward() {}, prefetch() {} };
  await act(() => root.render(React.createElement(AppRouterContext.Provider, { value: router }, React.createElement(component, props))));
  const all = <T extends Element>(selector: string) => [...container.querySelectorAll(selector)] as unknown as T[];
  return {
    text: () => (container.textContent ?? "").replace(/\s+/g, " "),
    all,
    labelled: (words: string) => {
      const l = all<HTMLLabelElement>("label").find((x) => x.textContent?.includes(words));
      assert.ok(l, `nothing labelled ${words}`);
      return l.querySelector("input, select") as HTMLInputElement;
    },
    click: (name: string) =>
      act(async () => {
        const b = all<HTMLButtonElement>("button").find((x) => x.textContent === name);
        assert.ok(b, `no ${name} button`);
        b.click();
      }),
    unmount: async () => {
      await act(() => root.unmount());
      container.remove();
    },
  };
}

const choose = (select: HTMLInputElement, value: string) =>
  act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });

/** Types into a text input past React's own value tracking, so it hears the change. */
const type = (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

async function sentBy(run: () => Promise<void>): Promise<{ url: string; method: string; body: Record<string, unknown> }[]> {
  const real = globalThis.fetch;
  const sent: { url: string; method: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url).includes("/storage/v1/")) return Response.json({ Key: RECEIPT });
    sent.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : {} });
    if (url === "/api/reimbursements/upload-url") return Response.json({ path: RECEIPT, token: "signed" });
    return Response.json({ reimbursement: {} });
  }) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = real;
  }
  return sent;
}

test("form: 'Uber or Lyft (I paid)' asks for the cost and the receipt, hides mileage, tolls and parking, and sends nothing without them", async () => {
  const f = await mount(ReimbursementForm, { rates: RATES, today: "2026-12-24", onDone() {}, onCancel() {} });
  try {
    await choose(f.labelled("Reason"), "errands");
    await act(async () => f.labelled("Uber or Lyft (I paid)").click());
    assert.match(f.text(), /What the ride cost/);
    assert.match(f.text(), /receipt \(photo or PDF, required\)/);
    assert.doesNotMatch(f.text(), /Type the miles|Tolls|Parking/);
    const sent = await sentBy(() => f.click("Submit"));
    assert.equal(sent.length, 0);
    assert.match(f.text(), /Type what the ride cost/);
  } finally {
    await f.unmount();
  }
});

test("form: a new ride is submitted with its cost and the receipt picked for it", async () => {
  const f = await mount(ReimbursementForm, { rates: RATES, today: "2026-12-24", onDone() {}, onCancel() {} });
  try {
    await choose(f.labelled("Reason"), "errands");
    await act(async () => f.labelled("Uber or Lyft (I paid)").click());
    await type(f.labelled("What the ride cost"), "18.34");
    const [upload] = await sentBy(async () => {
      const [input] = f.all<HTMLInputElement>("input[type=file]");
      Object.defineProperty(input, "files", { value: [new File(["jpeg"], "ride.jpg", { type: "image/jpeg" })] });
      await act(async () => {
        input.dispatchEvent(new Event("change", { bubbles: true }));
        for (let i = 0; i < 200 && !f.text().includes("ride.jpg"); i++) await new Promise((r) => setTimeout(r, 10));
      });
    });
    assert.equal(upload.body.kind, "receipts");
    assert.match(f.text(), /ride\.jpg/);
    const [sent] = await sentBy(() => f.click("Submit"));
    assert.equal(sent.url, "/api/reimbursements");
    assert.equal(sent.method, "POST");
    assert.deepEqual(sent.body.mileage, { mode: "ride" });
    assert.equal(sent.body.ride_fare, "18.34");
    assert.deepEqual(sent.body.receipt_paths, [RECEIPT]);
  } finally {
    await f.unmount();
  }
});

test("form: a trip in their own car still sends its miles, tolls and parking, and no fare", async () => {
  const editing = { ...saved(), mileage_mode: "typed", miles: 12, tolls_cents: 450, parking_cents: 800, ride_fare_cents: 0 };
  const f = await mount(ReimbursementForm, { rates: RATES, today: "2026-12-24", editing, onDone() {}, onCancel() {} });
  try {
    const [sent] = await sentBy(() => f.click("Save"));
    assert.deepEqual(sent.body.mileage, { mode: "typed", miles: "12" });
    assert.equal(sent.body.tolls, "4.50");
    assert.equal(sent.body.parking, "8.00");
    assert.ok(!("ride_fare" in sent.body));
  } finally {
    await f.unmount();
  }
});

test("form: a saved ride opens as a ride, and saving it sends the fare and Receipt", async () => {
  const editing = saved();
  let done = "";
  const f = await mount(ReimbursementForm, { rates: RATES, today: "2026-12-24", editing, onDone: (m: string) => (done = m), onCancel() {} });
  try {
    assert.equal(f.labelled("What the ride cost").value, "18.34");
    const [sent] = await sentBy(() => f.click("Save"));
    assert.equal(sent.method, "PATCH");
    assert.deepEqual(sent.body.mileage, { mode: "ride" });
    assert.equal(sent.body.ride_fare, "18.34");
    assert.deepEqual(sent.body.receipt_paths, [RECEIPT]);
    assert.ok(!("tolls" in sent.body));
    assert.equal(done, "Saved.");
    await f.click("remove");
    const none = await sentBy(() => f.click("Save"));
    assert.equal(none.length, 0);
    assert.match(f.text(), /Add the Uber or Lyft receipt/);
  } finally {
    await f.unmount();
  }
});

test("queue: the Approver sees the fare, others at the same event, and only the fare to adjust", async () => {
  const also = [{ full_name: "Dee Driver", miles: 12.3, ride_fare_cents: 0 }, { full_name: "Lee Rider", miles: 0, ride_fare_cents: 2450 }];
  const item = { ...saved(), full_name: "Rae Rider", owner: false, also, refused: null };
  const card = await mount(ReimbursementQueue, { submitted: [item], approved: [], decided: [], viewerIsOwner: false });
  try {
    assert.match(card.text(), /Uber or Lyft fare, paid by the staff member: \$18\.34/);
    assert.match(card.text(), /Also submitted for this event: Dee Driver, 12\.3 mi; Lee Rider, \$24\.50 Uber or Lyft/);
    await card.click("Adjust");
    assert.deepEqual(card.all<HTMLOptionElement>("option").map((o) => o.value), ["ride_fare"]);
    assert.match(card.text(), /Uber or Lyft fare now: \$18\.34/);
    assert.equal(card.labelled("New amount").value, "18.34");
  } finally {
    await card.unmount();
  }
});
