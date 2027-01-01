// An invite email's link, followed the way a new hire does: the email a manager
// sends, the page it opens (app/auth/invite), and its button (POST
// /api/auth/invite), against a stand-in Supabase. Invented people.   npm test

import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import { loadAppModule, requestCookies, startFakeSupabase, SUPABASE_URL, type FakeSupabase } from "./testing/fakeSupabase.ts";

const { renderToStaticMarkup } = createRequire(import.meta.url)("react-dom/server") as typeof import("react-dom/server");
const { POST: resend } = await loadAppModule<{ POST: (r: Request, c: { params: { id: string } }) => Promise<Response> }>("app/api/profiles/[id]/invite/route.ts");
const { POST: press } = await loadAppModule<{ POST: (r: Request) => Promise<Response> }>("app/api/auth/invite/route.ts");
const { default: InvitePage } = await loadAppModule<{ default: (p: { searchParams: { t?: string } }) => Promise<React.ReactElement> }>("app/auth/invite/page.tsx");

const SITE = "https://time.withers-ventures.com";
const BOSS = "00000000-0000-0000-0000-0000000000a1";
const PAT = "00000000-0000-0000-0000-0000000000c1";
const DAY = 24 * 3600_000;
const EXPIRED = `${SITE}/login?error=link`;
const CHOOSE = `${SITE}/auth/set-password`;

let db: FakeSupabase;
let refuseToken = false;
const pat = () => db.authUsers.find((u) => u.id === PAT)!;

beforeEach(() => {
  mock.timers.reset();
  refuseToken = false;
  process.env.NEXT_PUBLIC_SITE_URL = SITE;
  process.env.RESEND_API_KEY = "test-resend-key";
  db = startFakeSupabase({
    profiles: [
      { id: BOSS, full_name: "Bo Boss", role: "manager", active: true },
      { id: PAT, full_name: "Pat Doe", role: "employee", active: true },
    ],
  });
  db.authUsers = [{ id: PAT, email: "pat@example.test", last_sign_in_at: null }];
  // GoTrue's verify: the token it made signs that person in, and stamps it.
  const project = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.url !== `${SUPABASE_URL}/auth/v1/verify`) return project(input, init);
    const { type, token_hash } = (await request.json()) as { type: string; token_hash: string };
    if (refuseToken || token_hash !== `hashed-${type}-${PAT}`) return Response.json({ code: 403, error_code: "otp_expired", msg: "expired" }, { status: 403 });
    pat().last_sign_in_at = new Date().toISOString();
    db.signIn(PAT);
    return Response.json({ access_token: `token-for-${PAT}`, token_type: "bearer", expires_in: 3600, refresh_token: "r", user: pat() });
  }) as typeof fetch;
});

/** A manager presses Resend invite, then signs out. Returns the emailed link's token. */
async function emailed(): Promise<string> {
  db.signIn(BOSS);
  const res = await resend(new Request(`${SITE}/api/profiles/${PAT}/invite`, { method: "POST" }), { params: { id: PAT } });
  assert.equal(res.status, 200);
  signOut();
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

test("once used it signs nobody else in, but the person it signed in can still choose a password", async () => {
  const t = await emailed();
  assert.equal(await pressed(t), CHOOSE);
  assert.equal(await pressed(t), CHOOSE); // a double tap
  assert.equal(await open(t), CHOOSE); // they closed the page and opened the email again
  signOut();
  await refused(t, "used, on another phone");
});

test("an older email works as well as the newest, until one is used", async () => {
  const older = await emailed();
  const newer = await emailed();
  assert.equal(await pressed(older), CHOOSE);
  signOut();
  await refused(newer, "the account has been signed in to");
});

test("it works for someone who has signed in before", async () => {
  pat().last_sign_in_at = "2026-09-01T12:00:00.123456Z";
  assert.equal(await pressed(await emailed()), CHOOSE);
});

test("it is refused while they are blocked or archived, and after their email changes", async () => {
  const t = await emailed();
  pat().banned_until = "2999-01-01T00:00:00Z";
  await refused(t, "blocked");
  pat().banned_until = null;
  db.rows("profiles")[1].active = false;
  await refused(t, "archived");
  db.rows("profiles")[1].active = true;
  pat().email = "new@example.test";
  await refused(t, "email changed");
  pat().email = "pat@example.test";
  assert.equal(await pressed(t), CHOOSE);
});

test("a link that was changed or made up is refused", async () => {
  const t = await emailed();
  const [id, expires, sig] = t.split(".");
  for (const bad of ["", id, `${id}.${expires}`, `${id}.${expires}.`, `${id}.${Number(expires) + DAY}.${sig}`, `${BOSS}.${expires}.${sig}`, `${id}.soon.${sig}`, `${t}.x`, `${id}.${expires}.${"A".repeat(43)}`])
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
  refuseToken = true;
  assert.equal(await pressed(t), `${SITE}/login?error=session`);
  refuseToken = false;
  assert.equal(await pressed(t), CHOOSE);
});
