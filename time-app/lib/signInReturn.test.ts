// Signed out, a link opens sign-in carrying the page it was for: the middleware,
// against a stand-in Supabase (testing/fakeSupabase.ts). The login page's half is
// loginPage.test.ts; which paths count, nextPath.test.ts.   npm test

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server.js";

import { loadAppModule, startFakeSupabase, type FakeSupabase } from "./testing/fakeSupabase.ts";

const { middleware } = await loadAppModule<{ middleware: (r: NextRequest) => Promise<Response> }>("middleware.ts");

const OWNER = "00000000-0000-0000-0000-0000000000a1";
const SITE = "https://finance.withers-ventures.com";
const LINK = "/payroll/utilities/11111111-2222-4333-8444-555555555555";

let db: FakeSupabase;
beforeEach(() => {
  db = startFakeSupabase({ profiles: [{ id: OWNER, role: "owner", active: false, full_name: "Owner" }] });
});

/** Where the middleware sends a browser that opens `path`, or null if it lets it through. */
async function sentTo(path: string): Promise<string | null> {
  const headers = { host: new URL(SITE).host, cookie: db.cookieHeader() };
  return (await middleware(new NextRequest(new URL(path, SITE), { headers }))).headers.get("location");
}

test("signed out, a link goes to sign-in and carries the page with its query", async () => {
  const login = new URL((await sentTo(`${LINK}?from=email`))!);
  assert.equal(login.origin + login.pathname, `${SITE}/login`);
  assert.deepEqual([...login.searchParams], [["next", `${LINK}?from=email`]]);
});

test("already signed in, the sign-in page goes straight on to the page it carries", async () => {
  db.signIn(OWNER);
  assert.equal(await sentTo(`/login?next=${encodeURIComponent(LINK)}`), SITE + LINK);
});

test("already signed in, the sign-in page never goes on to another site", async () => {
  db.signIn(OWNER);
  for (const next of ["https://evil.example/x", "//evil.example/x", "/\\evil.example/x"])
    assert.equal(await sentTo(`/login?next=${encodeURIComponent(next)}`), `${SITE}/`, next);
});
