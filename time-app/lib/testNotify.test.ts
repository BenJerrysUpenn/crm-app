// "Send test notification" on My account: the route sends through the normal
// pipeline and the form turns its answer into one line. Email and text must
// each say whether the provider refused or nothing was tried.
//
//   npm test        (node --test; Node runs TypeScript directly)

import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { testNotifyMessage } from "./testNotify.ts";
import { loadAppModule, startFakeSupabase } from "./testing/fakeSupabase.ts";

const route = await loadAppModule<{ POST: () => Promise<Response> }>("app/api/test-notify/route.ts");

const SAM = "00000000-0000-0000-0000-00000000000b";
let providerStatus: { resend: number; quo: number };

function signInSam(phone: string | null, email: string | null) {
  const db = startFakeSupabase({
    profiles: [{ id: SAM, role: "employee", active: true, full_name: "Sam Lee", phone, notif_prefs: {} }],
    notifications: [],
  });
  if (email) db.emails = { [SAM]: email };
  db.external = async (request) =>
    new Response("{}", {
      status: new URL(request.url).hostname === "api.resend.com" ? providerStatus.resend : providerStatus.quo,
    });
  db.signIn(SAM);
}

async function pressTestButton() {
  const res = await route.POST();
  assert.equal(res.status, 200);
  return testNotifyMessage(await res.json());
}

beforeEach(() => {
  process.env.RESEND_API_KEY = "re_test";
  process.env.QUO_API_KEY = "quo_test";
  process.env.QUO_PHONE_NUMBER_ID = "PNtest";
  process.env.QUO_TEXT_TO = "+12155550101";
  providerStatus = { resend: 200, quo: 200 };
  signInSam("+12155550101", "sam@example.test");
});

afterEach(() => {
  delete process.env.RESEND_API_KEY;
  delete process.env.QUO_API_KEY;
  delete process.env.QUO_PHONE_NUMBER_ID;
  delete process.env.QUO_TEXT_TO;
});

test("the test button says both went out", async () => {
  assert.equal(await pressTestButton(), "Bell: yes · Email: sent · Text: sent");
});

test("the test button names Quo when only the text was refused", async (t) => {
  t.mock.method(console, "error", () => {});
  providerStatus.quo = 400;
  assert.equal(await pressTestButton(), "Bell: yes · Email: sent · Text: Quo refused it");
});

test("the test button names Resend when only the email was refused", async (t) => {
  t.mock.method(console, "error", () => {});
  providerStatus.resend = 401;
  assert.equal(await pressTestButton(), "Bell: yes · Email: Resend refused it · Text: sent");
});

test("the test button does not blame a provider when nothing was tried", async () => {
  delete process.env.RESEND_API_KEY;
  process.env.QUO_TEXT_TO = "+12155550199";
  assert.equal(
    await pressTestButton(),
    "Bell: yes · Email: not sent (email not set up, or your email toggle is off) · Text: not sent (texting is not on for your number yet, or your text toggle is off)",
  );
});

test("the test button says when there is no email or phone on file", async () => {
  signInSam(null, null);
  assert.equal(await pressTestButton(), "Bell: yes · Email: no email on file · Text: no phone on file");
});
