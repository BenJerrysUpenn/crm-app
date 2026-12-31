// The emailed sign-in link (app/auth/confirm) against a stand-in Supabase: it
// ends on this site's own pages, whatever is added to it.   npm test

import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import { loadAppModule, startFakeSupabase, SUPABASE_URL } from "./testing/fakeSupabase.ts";

const { GET } = await loadAppModule<{ GET: (request: Request) => Promise<Response> }>("app/auth/confirm/route.ts");

const SITE = "https://time.withers-ventures.com";
/** The token Supabase issued for a link of this type; it verifies under no other type. */
const goodToken = (type: string) => `good-${type}-token`;

beforeEach(() => {
  startFakeSupabase({ profiles: [] });
  const project = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.url !== `${SUPABASE_URL}/auth/v1/verify`) return project(input, init);
    const { type, token_hash } = (await request.json()) as { type: string; token_hash: string };
    if (token_hash !== goodToken(type)) return Response.json({ code: 403, error_code: "otp_expired", msg: "expired" }, { status: 403 });
    const user = { id: "00000000-0000-0000-0000-0000000000c1", aud: "authenticated", role: "authenticated", email: "pat@example.test" };
    return Response.json({ access_token: "a.b.c", token_type: "bearer", expires_in: 3600, refresh_token: "r", user });
  }) as typeof fetch;
});

/** Where the link sends the browser. */
const landsOn = async (query: string) => (await GET(new Request(`${SITE}/auth/confirm${query}`))).headers.get("location");

test("a good link goes to the set-password page", async () => {
  for (const type of ["invite", "magiclink", "recovery"])
    assert.equal(await landsOn(`?token_hash=${goodToken(type)}&type=${type}`), `${SITE}/auth/set-password`);
});

test("nothing added to a good link sends it to another site", async () => {
  for (const next of ["https://evil.example/x", "//evil.example/x", "/\\evil.example/x", "/schedule"])
    assert.equal(await landsOn(`?token_hash=${goodToken("invite")}&type=invite&next=${encodeURIComponent(next)}`), `${SITE}/auth/set-password`, next);
});

test("an expired or incomplete link goes to sign-in, which says so", async () => {
  for (const query of ["?token_hash=old&type=invite", `?token_hash=${goodToken("invite")}`, "?type=invite", ""])
    assert.equal(await landsOn(query), `${SITE}/login?error=link`, query);
});
