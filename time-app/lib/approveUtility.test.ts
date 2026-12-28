// The page the approve link opens (components/finance/ApproveUtility.tsx):
// rendered into a DOM (happy-dom), the route's answer given here.   npm test

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { Window } from "happy-dom";

import { loadAppModule } from "./testing/fakeSupabase.ts";

const browser = new Window({ url: "http://finance.localhost/payroll/utilities/x" });
for (const key of ["window", "self", "document", "navigator", "localStorage", "Node", "HTMLElement", "Event", "getComputedStyle", "MutationObserver"]) {
  Object.defineProperty(globalThis, key, {
    value: (browser as unknown as Record<string, unknown>)[key],
    configurable: true,
    writable: true,
  });
}
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const require = createRequire(import.meta.url);
const React = require("react") as typeof import("react");
const { act } = React as unknown as { act: (fn: () => void | Promise<void>) => Promise<void> };
const { createRoot } = require("react-dom/client") as typeof import("react-dom/client");
const { default: ApproveUtility } = await loadAppModule<{ default: (p: { id: string }) => React.ReactElement }>("components/finance/ApproveUtility.tsx");

after(async () => {
  await browser.happyDOM.close();
});

const ID = "11111111-2222-4333-8444-555555555555";
const PAYMENT = { id: ID, payee: "Example Landlord", electric_cents: 10000, water_cents: 2500, total_cents: 12500, arrive_by: "2027-01-01", approve_by: "2026-12-23", status: "approved" };

test("opening the page approves once, with no second click; a lost answer can be tried again", async () => {
  const calls: string[] = [];
  const answers: (() => Response)[] = [
    () => { throw new TypeError("network"); },
    () => Response.json({ error: "It is too late." }, { status: 409 }),
    () => Response.json({ payment: PAYMENT }),
  ];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url}`);
    return answers[calls.length - 1]();
  }) as typeof fetch;
  const container = document.createElement("div");
  const root = createRoot(container);
  const text = () => container.textContent ?? "";
  const again = () => act(async () => (container.querySelector("button") as unknown as HTMLButtonElement).click());
  document.body.appendChild(container);
  try {
    await act(async () => root.render(React.createElement(React.StrictMode, null, React.createElement(ApproveUtility, { id: ID }))));
    assert.deepEqual(calls, [`POST /api/payroll/utilities/${ID}/approve`]);
    assert.match(text(), /Not approved.*its answer was lost/);
    await again();
    assert.match(text(), /Not approved.*It is too late\./);
    await again();
    assert.match(text(), /^Approved\$125\.00 to Example Landlord: electric \$100\.00, water \$25\.00/);
    assert.equal(calls.length, 3);
    assert.equal(container.querySelector("button"), null);
  } finally {
    await act(() => root.unmount());
    container.remove();
    globalThis.fetch = realFetch;
  }
});
