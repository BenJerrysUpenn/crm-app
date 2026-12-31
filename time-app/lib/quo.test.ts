// Which numbers get a text, and what Quo is asked to send (lib/quo.ts).
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { sendText } from "./quo.ts";

const realFetch = globalThis.fetch;
let requests: { url: string; headers: Headers; body: Record<string, unknown> }[];
let reply: () => Response;

beforeEach(() => {
  process.env.QUO_API_KEY = "quo_test";
  process.env.QUO_PHONE_NUMBER_ID = "PNtest";
  process.env.QUO_TEXT_TO = "+12155550101, +442071838750";
  requests = [];
  reply = () => new Response("{}", { status: 202 });
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    requests.push({ url, headers: new Headers(init.headers), body: JSON.parse(init.body as string) });
    return reply();
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.QUO_API_KEY;
  delete process.env.QUO_PHONE_NUMBER_ID;
  delete process.env.QUO_TEXT_TO;
});

test("a phone number is read however it was typed", async () => {
  for (const [typed, number] of [
    ["2155550101", "+12155550101"],
    ["(215) 555-0101", "+12155550101"],
    ["12155550101", "+12155550101"],
    ["+1 215-555-0101", "+12155550101"],
    [" +12155550101 ", "+12155550101"],
    ["+442071838750", "+442071838750"],
    [" +442071838750", "+442071838750"],
  ]) {
    assert.equal(await sendText(typed, "hi"), "sent", typed);
    assert.deepEqual(requests.pop()?.body.to, [number], typed);
  }
});

test("what is not a phone number never reaches Quo", async () => {
  for (const bad of ["", "555-0101", "22155550101", "+123", "ask Sam"]) {
    // Listed too, so being off the list is not what holds it back.
    process.env.QUO_TEXT_TO = `+12155550101,${bad}`;
    assert.equal(await sendText(bad, "hi"), "skipped", bad);
  }
  assert.equal(requests.length, 0);
});

test("a text goes to Quo from the shop's number", async () => {
  assert.equal(await sendText("215-555-0101", "Your shift starts at 4"), "sent");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://api.quo.com/messages");
  assert.equal(requests[0].headers.get("authorization"), "quo_test");
  assert.equal(requests[0].headers.get("quo-api-version"), "2026-03-30");
  assert.deepEqual(requests[0].body, {
    content: "Your shift starts at 4",
    from: "PNtest",
    to: ["+12155550101"],
    inboxStatus: "done",
  });
});

test("a long text is cut to what Quo accepts", async () => {
  await sendText("2155550101", "x".repeat(2000));
  assert.equal((requests[0].body.content as string).length, 1600);
});

test("only the listed numbers are texted", async () => {
  process.env.QUO_TEXT_TO = "(215) 555-0101, +12155550102";
  assert.equal(await sendText("2155550101", "hi"), "sent");
  assert.equal(await sendText("2155550102", "hi"), "sent");
  assert.equal(await sendText("2155550103", "hi"), "skipped");
  assert.equal(await sendText("ask Sam", "hi"), "skipped");
  assert.equal(requests.length, 2);
});

test("a stray comma in the list matches nobody", async () => {
  process.env.QUO_TEXT_TO = "+12155550101,";
  assert.equal(await sendText("ask Sam", "hi"), "skipped");
  assert.equal(requests.length, 0);
});

test("there is no setting that texts everyone", async () => {
  process.env.QUO_TEXT_TO = "everyone";
  assert.equal(await sendText("2155550103", "hi"), "skipped");
  assert.equal(requests.length, 0);
});

test("nothing is sent until all three variables are set", async () => {
  for (const name of ["QUO_API_KEY", "QUO_PHONE_NUMBER_ID", "QUO_TEXT_TO"]) {
    const value = process.env[name];
    delete process.env[name];
    assert.equal(await sendText("2155550101", "hi"), "skipped", name);
    process.env[name] = value;
  }
  assert.equal(requests.length, 0);
});

test("a refusal and a dead network are failed sends, with the reason logged", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  reply = () => new Response('{"message":"A2P Registration Not Approved"}', { status: 400 });
  assert.equal(await sendText("2155550101", "hi"), "failed");
  assert.match(String(log.mock.calls[0].arguments[0]), /400 .*A2P Registration Not Approved/);
  reply = () => {
    throw new Error("network down");
  };
  assert.equal(await sendText("2155550101", "hi"), "failed");
  assert.match(String(log.mock.calls[1].arguments[1]), /network down/);
});
