// Signing in opens the page you came for (app/login/page.tsx): the form filled
// in and sent in a DOM (happy-dom), Supabase's answer given here.   npm test

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { Window } from "happy-dom";

import { loadAppModule, startFakeSupabase, SUPABASE_URL } from "./testing/fakeSupabase.ts";

const SITE = "https://finance.withers-ventures.com";
const LINK = "/payroll/utilities/11111111-2222-4333-8444-555555555555";

const browser = new Window({ url: `${SITE}/login` });
for (const key of ["window", "self", "document", "navigator", "localStorage", "location", "Node", "HTMLElement", "Event", "getComputedStyle", "MutationObserver"]) {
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
const { AppRouterContext } = require("next/dist/shared/lib/app-router-context.shared-runtime.js") as { AppRouterContext: React.Context<unknown> };
const { default: LoginPage } = await loadAppModule<{ default: () => React.ReactElement }>("app/login/page.tsx");
const { createClient } = await loadAppModule<typeof import("./supabase/client.ts")>("lib/supabase/client.ts");

startFakeSupabase({});
// GoTrue's password grant: one right password, anything else refused.
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(input, init);
  assert.equal(request.url, `${SUPABASE_URL}/auth/v1/token?grant_type=password`);
  if (((await request.json()) as { password: string }).password !== "right")
    return Response.json({ code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" }, { status: 400 });
  return Response.json({
    access_token: "token",
    refresh_token: "refresh",
    token_type: "bearer",
    expires_in: 3600,
    user: { id: "00000000-0000-0000-0000-0000000000a1", aud: "authenticated", role: "authenticated" },
  });
}) as typeof fetch;

after(async () => {
  // The page's own client (a browser has one): it refreshes the session, and
  // listens to other tabs, until disposed.
  await createClient().auth.dispose();
  await browser.happyDOM.close();
});

/** Fills in and sends the sign-in form at `path`. Returns where the app went, and what the page says. */
async function signIn(path: string, password: string): Promise<{ went: string[]; text: string }> {
  browser.happyDOM.setURL(SITE + path);
  const went: string[] = [];
  const router = { push: (to: string) => void went.push(to), refresh() {}, replace() {}, back() {}, forward() {}, prefetch() {} };
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const type = (selector: string, value: string) => {
    const input = container.querySelector(selector) as HTMLInputElement;
    // React watches `value` on the element itself; a browser sets it underneath.
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const button = () => container.querySelector("button[type=submit]") as HTMLButtonElement;
  try {
    await act(async () => root.render(React.createElement(AppRouterContext.Provider, { value: router }, React.createElement(LoginPage))));
    await act(async () => {
      type("input[type=email]", "owner@example.test");
      type("input[type=password]", password);
    });
    await act(async () => button().click());
    for (let i = 0; i < 100 && button().disabled; i++) await act(() => new Promise((done) => setTimeout(done, 10)));
    return { went, text: container.textContent ?? "" };
  } finally {
    await act(() => root.unmount());
    container.remove();
  }
}

test("signing in opens the page the link was for", async () => {
  assert.deepEqual((await signIn(`/login?next=${encodeURIComponent(LINK)}`, "right")).went, [LINK]);
});

test("signing in with no page to go back to opens the home page", async () => {
  assert.deepEqual((await signIn("/login", "right")).went, ["/"]);
});

test("signing in never opens another site", async () => {
  assert.deepEqual((await signIn(`/login?next=${encodeURIComponent("https://evil.example/x")}`, "right")).went, ["/"]);
});

test("a wrong password goes nowhere and says why", async () => {
  const { went, text } = await signIn(`/login?next=${encodeURIComponent(LINK)}`, "wrong");
  assert.deepEqual(went, []);
  assert.match(text, /Invalid login credentials/);
});

test("sent here by a link that no longer works, the page says so and what to do", async () => {
  const { text } = await signIn("/login?error=link", "wrong");
  assert.match(text, /That link has expired or was already used\. Ask your manager to resend it, or reset your password\./);
  assert.match((await signIn("/login?error=retry", "wrong")).text, /Wait a minute, then open the link in your email again\./);
});
