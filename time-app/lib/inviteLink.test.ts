// An invite email's link, followed the way a new hire does: the email a manager
// sends, the page it opens (app/auth/invite), and its button (POST
// /api/auth/invite), against a stand-in Supabase. Invented people.   npm test

import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { NextRequest } from "next/server.js";

import { loadAppModule, requestCookies, startFakeSupabase, SUPABASE_URL, type FakeSupabase } from "./testing/fakeSupabase.ts";

const { renderToStaticMarkup } = createRequire(import.meta.url)("react-dom/server") as typeof import("react-dom/server");
const { POST: resend } = await loadAppModule<{ POST: (r: Request, c: { params: { id: string } }) => Promise<Response> }>("app/api/profiles/[id]/invite/route.ts");
const { POST: addPerson } = await loadAppModule<{ POST: (r: Request) => Promise<Response> }>("app/api/profiles/route.ts");
const { middleware } = await loadAppModule<{ middleware: (r: NextRequest) => Promise<Response> }>("middleware.ts");
const { POST: press } = await loadAppModule<{ POST: (r: Request) => Promise<Response> }>("app/api/auth/invite/route.ts");
const { default: InvitePage } = await loadAppModule<{ default: (p: { searchParams: { t?: string } }) => Promise<React.ReactElement> }>("app/auth/invite/page.tsx");

const SITE = "https://time.withers-ventures.com";
const BOSS = "00000000-0000-0000-0000-0000000000a1";
const PAT = "00000000-0000-0000-0000-0000000000c1";
const DAY = 24 * 3600_000;
const EXPIRED = `${SITE}/login?error=link`;
const CHOOSE = `${SITE}/auth/set-password`;

let db: FakeSupabase;
/** A Supabase path that answers with an error, or null. */
let failing: string | null = null;
const pat = () => db.authUsers.find((u) => u.id === PAT)!;

beforeEach(() => {
  mock.timers.reset();
  failing = null;
  delete process.env.STARTER_PASSWORD;
  process.env.NEXT_PUBLIC_SITE_URL = SITE;
  process.env.RESEND_API_KEY = "test-resend-key";
  db = startFakeSupabase({
    profiles: [
      { id: BOSS, full_name: "Bo Boss", role: "manager", active: true },
      { id: PAT, full_name: "Pat Doe", role: "employee", active: true },
    ],
  });
  db.authUsers = [
    { id: BOSS, email: "boss@example.test", last_sign_in_at: null },
    { id: PAT, email: "pat@example.test", last_sign_in_at: null },
  ];
  // GoTrue's verify: a token it made, under its own type, stamps the sign-in and
  // answers with a session. Only the app can put that session in the cookies.
  const project = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (failing && request.url.startsWith(SUPABASE_URL + failing)) return Response.json({ code: 500, error_code: "unexpected_failure", msg: "down" }, { status: 500 });
    if (request.url !== `${SUPABASE_URL}/auth/v1/verify`) return project(input, init);
    const { type, token_hash } = (await request.json()) as { type: string; token_hash: string };
    const user = db.authUsers.find((u) => token_hash === `hashed-${type}-${u.id}`);
    if (!user) return Response.json({ code: 403, error_code: "otp_expired", msg: "expired" }, { status: 403 });
    user.last_sign_in_at = new Date().toISOString();
    db.signIn(String(user.id)); // makes the access token good
    signOut();
    return Response.json({ access_token: `token-for-${user.id}`, token_type: "bearer", expires_in: 3600, refresh_token: "r", user });
  }) as typeof fetch;
});

/** A manager presses Resend invite, then signs out. Returns the emailed link's token. */
async function emailed(): Promise<string> {
  db.signIn(BOSS);
  const res = await resend(new Request(`${SITE}/api/profiles/${PAT}/invite`, { method: "POST" }), { params: { id: PAT } });
  assert.equal(res.status, 200);
  signOut();
  return newestLink();
}
function newestLink(): string {
  const link = new URL(db.outbox.at(-1)!.text.match(/https:\S+\/auth\/invite\S+/)![0]);
  assert.equal(link.origin, SITE);
  return link.searchParams.get("t")!;
}
const signOut = () => requestCookies().getAll().forEach(({ name }) => requestCookies().set(name, ""));

/** What opening the link shows, or where it sends the browser. */
async function open(t?: string): Promise<string> {
  try {
    return renderToStaticMarkup(await InvitePage({ searchParams: { t } }));
  } catch (e) {
    const digest = (e as { digest?: string }).digest;
    if (!digest?.startsWith("NEXT_REDIRECT")) throw e;
    return SITE + digest.split(";")[2];
  }
}
async function pressed(t: string): Promise<string | null> {
  const res = await press(new Request(`${SITE}/api/auth/invite`, { method: "POST", body: new URLSearchParams({ t }) }));
  assert.equal(res.status, 303);
  return res.headers.get("location");
}
async function refused(t: string, why: string) {
  assert.equal(await open(t), EXPIRED, why);
  assert.equal(await pressed(t), EXPIRED, why);
}
const daysLater = (days: number) => mock.timers.enable({ apis: ["Date"], now: Date.now() + days * DAY });

test("the link still works six days later, and opening it does not use it up", async () => {
  const t = await emailed();
  assert.match(db.outbox[0].text, /works once, for 7 days/);
  daysLater(6);
  for (let i = 0; i < 2; i++) assert.match(await open(t), /Welcome, Pat.*pat@example\.test.*Choose my password/);
  assert.equal(pat().last_sign_in_at, null);
  assert.equal(await pressed(t), CHOOSE);
});

test("after seven days it has expired", async () => {
  const t = await emailed();
  daysLater(7.01);
  await refused(t, "expired");
});

test("someone just added on the Team page follows the link to choose their first password", async () => {
  db.signIn(BOSS);
  const res = await addPerson(new Request(`${SITE}/api/profiles`, { method: "POST", body: JSON.stringify({ email: "new@example.test", full_name: "Nia New" }) }));
  assert.equal(res.status, 200);
  signOut();
  const t = newestLink();
  assert.match(await open(t), /Welcome, Nia.*new@example\.test/);
  assert.equal(await pressed(t), CHOOSE);
});

test("the link and its button are reached without being signed in", async () => {
  for (const [method, path] of [["GET", "/auth/invite?t=x"], ["POST", "/api/auth/invite"]]) {
    const res = await middleware(new NextRequest(SITE + path, { method, headers: { host: new URL(SITE).host } }));
    assert.deepEqual([res.status, res.headers.get("location")], [200, null], path);
  }
});

test("once used it signs nobody else in, but the person it signed in can still choose a password", async () => {
  const t = await emailed();
  assert.equal(await pressed(t), CHOOSE);
  assert.equal(await pressed(t), CHOOSE); // a double tap
  assert.equal(await open(t), CHOOSE); // they closed the page and opened the email again
  signOut();
  await refused(t, "used, on another phone");
  db.signIn(BOSS);
  await refused(t, "used, on a phone someone else is signed in on");
});

test("an older email works as well as the newest, until one is used", async () => {
  const older = await emailed();
  const newer = await emailed();
  assert.equal(await pressed(older), CHOOSE);
  signOut();
  await refused(newer, "the account has been signed in to");
});

test("it works, once, for someone who has signed in before", async () => {
  pat().last_sign_in_at = "2026-09-01T12:00:00.123456Z";
  const t = await emailed();
  assert.equal(await pressed(t), CHOOSE);
  signOut();
  await refused(t, "used");
});

test("it is refused while they are blocked or archived, and after their email changes", async () => {
  const t = await emailed();
  pat().banned_until = "2999-01-01T00:00:00Z";
  await refused(t, "blocked");
  pat().banned_until = null;
  db.rows("profiles")[1].archived_at = "2026-10-01T00:00:00Z";
  await refused(t, "archived");
  db.rows("profiles")[1].archived_at = null;
  pat().email = "new@example.test";
  await refused(t, "email changed");
  pat().email = "pat@example.test";
  assert.equal(await pressed(t), CHOOSE);
});

test("it works for someone on the team but off the schedule", async () => {
  db.rows("profiles")[1].active = false;
  const t = await emailed();
  assert.match(await open(t), /Choose my password/);
  assert.equal(await pressed(t), CHOOSE);
});

test("a link whose account or profile is gone is refused", async () => {
  const t = await emailed();
  db.tables.profiles.pop();
  await refused(t, "no profile");
  db.authUsers.pop();
  await refused(t, "no account");
});

test("a link that was changed or made up is refused", async () => {
  const t = await emailed();
  const [id, expires, sig] = t.split(".");
  for (const bad of ["", id, `${id}.${expires}`, `${id}.${expires}.`, `${id}.${Number(expires) + DAY}.${sig}`, `${BOSS}.${expires}.${sig}`, `${id}.soon.${sig}`, `${t}.x`, `pat.${expires}.${sig}`, `${id}.${expires}.${"A".repeat(43)}`])
    await refused(bad, bad);
  assert.equal(await open(undefined), EXPIRED);
  assert.equal((await press(new Request(`${SITE}/api/auth/invite`, { method: "POST" }))).headers.get("location"), EXPIRED);
});

test("without the service key no link is signed", async () => {
  const { inviteToken } = await loadAppModule<typeof import("./inviteLink.ts")>("lib/inviteLink.ts");
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  assert.throws(() => inviteToken({ id: PAT, email: "pat@example.test" }), /SUPABASE_SERVICE_ROLE_KEY/);
});

test("if Supabase fails, the link is not used up", async () => {
  const t = await emailed();
  const retry = `${SITE}/login?error=retry`;
  for (failing of ["/auth/v1/admin/users/", "/rest/v1/profiles", "/auth/v1/admin/generate_link", "/auth/v1/verify"])
    assert.equal(await pressed(t), retry, failing);
  for (failing of ["/auth/v1/admin/users/", "/rest/v1/profiles"]) assert.equal(await open(t), retry, failing);
  failing = null;
  assert.equal(await pressed(t), CHOOSE);
});

test("each Supabase failure behind \"try again\" is logged", async (t) => {
  const link = await emailed();
  const logged = t.mock.method(console, "error", () => {});
  for (failing of ["/auth/v1/admin/users/", "/rest/v1/profiles", "/auth/v1/admin/generate_link", "/auth/v1/verify"]) {
    logged.mock.resetCalls();
    await pressed(link);
    assert.match(logged.mock.calls.map((c) => c.arguments.join(" ")).join("\n"), /^invite /m, failing);
  }
});
