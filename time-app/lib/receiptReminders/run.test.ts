// The receipt reminders end to end, the way the bj-box job runs them every 5
// minutes (run.ts through cli.ts). The stories, from the owner's rules of
// 2026-12-30 (withers-ventures-home #994):
//   * Someone who worked an event and has a car is asked for mileage in
//     #event-prep an hour after it ends (10am next day if that is past 9pm), once.
//   * A form already in means no ask; one that arrives later settles the ask,
//     with nothing said in Slack.
//   * A charge waiting on a receipt is asked about in #managers-chat when it
//     appears: its card holder, else the managers.
//   * Card charges have their own start day; with none set, only mileage is asked.
//   * One follow-up at 10am the next day, unless it is settled or answered.
//   * A photo in the thread goes to receipts@ once.
//   * Slack refusing or not answering never posts twice.
//
// Stand-ins: the database (lib/testing/receiptReminderStore.ts), Slack's Web API
// at the HTTP boundary (the real slack.ts runs), and the photo email.

import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import { loadAppModule } from "../testing/fakeSupabase.ts";
import { memoryReceiptReminderStore, type MemoryReceiptReminderStore } from "../testing/receiptReminderStore.ts";
import type * as Cli from "./cli.ts";
import type * as Slack from "./slack.ts";
import type { ChargeRow } from "./store.ts";
import type { CrewRow } from "./plan.ts";

const { runReceiptReminderCli } = await loadAppModule<typeof Cli>("lib/receiptReminders/cli.ts");
const { receiptSlack, MAX_FILE_BYTES } = await loadAppModule<typeof Slack>("lib/receiptReminders/slack.ts");

const EVENT_PREP = "C0B5Q5B1JP4";
const MANAGERS = "C0B5N3P78MU";
const ANA = "00000000-0000-0000-0000-00000000000a"; // manager, has a card
const BEN = "00000000-0000-0000-0000-00000000000b"; // manager
const USERS = [
  { id: "U0ANA", real_name: "Ana Able", profile: { real_name: "Ana Able", email: "ana@example.test" } },
  { id: "U0BEN", real_name: "Ben Baker", profile: { real_name: "Ben Baker", email: "ben@example.test" } },
];

const est = (day: string, hhmm: string) => `${day}T${hhmm}:00-05:00`;
type Msg = { ts: string; user?: string; bot_id?: string; subtype?: string; text: string; thread_ts?: string; files?: Slack.SlackFile[]; channel: string };

let clock = 0;
let db: MemoryReceiptReminderStore;
let msgs: Msg[];
let mail: Cli.PhotoEmail[];
let mailDown: boolean;
/** The next chat.postMessage: refused, or no answer. */
let nextPost: "refused" | "silent" | null;
let threadRefused: boolean;
let fileAnswer: () => Response;
let out: string[];
let err: string[];
let seq = 0;

const realFetch = globalThis.fetch;
async function slackHttp(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  assert.equal(request.headers.get("authorization"), "Bearer xoxb-test");
  const url = new URL(request.url);
  if (url.host === "files.slack.com") return fileAnswer();
  const form = new URLSearchParams(await request.text());
  const get = (k: string) => form.get(k)!;
  switch (url.pathname) {
    case "/api/chat.postMessage": {
      const how = nextPost;
      nextPost = null;
      if (how === "refused") return Response.json({ ok: false, error: "not_in_channel" });
      if (how === "silent") return new Response("down", { status: 503 });
      const ts = stamp();
      msgs.push({ ts, bot_id: "B0", text: get("text"), channel: get("channel"), thread_ts: form.get("thread_ts") ?? undefined });
      return Response.json({ ok: true, ts });
    }
    case "/api/conversations.replies":
      if (threadRefused) return Response.json({ ok: false, error: "missing_scope" });
      return Response.json({ ok: true, messages: msgs.filter((m) => m.channel === get("channel") && (m.ts === get("ts") || m.thread_ts === get("ts"))) });
    case "/api/users.lookupByEmail": {
      const user = USERS.find((u) => u.profile.email === get("email"));
      return Response.json(user ? { ok: true, user } : { ok: false, error: "users_not_found" });
    }
    case "/api/users.list":
      return Response.json({ ok: true, members: USERS });
  }
  throw new Error(`unexpected ${url}`);
}

const stamp = () => `${Math.floor(clock / 1000)}.${String(++seq).padStart(6, "0")}`;
const posts = () => msgs.filter((m) => m.bot_id);

async function tick(day: string, hhmm: string, argv: string[] = [], env: Record<string, string | undefined> = {}): Promise<number> {
  clock = Date.parse(est(day, hhmm));
  return runReceiptReminderCli(argv, {
    env: { DATABASE_URL: "postgres://x", RECEIPT_REMINDERS_SINCE: "2027-01-01", RECEIPT_REMINDERS_CARDS_SINCE: "2027-01-01", RECEIPT_REMINDERS_FROM: "bot@example.test", ...env },
    now: () => new Date(clock),
    openStore: async (_dsn, fn) => fn(db, { secret: async () => "xoxb-test" }),
    slackFor: receiptSlack,
    sendMail: async (m) => {
      if (mailDown) throw new Error("Gmail send failed");
      mail.push(m);
    },
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
}

function reply(user: string, text: string, files?: Slack.SlackFile[]) {
  const parent = msgs.find((m) => m.bot_id && !m.thread_ts)!;
  msgs.push({ ts: stamp(), user, text, files, subtype: files && "file_share", channel: parent.channel, thread_ts: parent.ts });
}

const crew = (over: Partial<CrewRow> = {}): CrewRow => ({
  deal_id: 1, event_date: "2027-01-17", start_time: "15:00", end_time: "17:00", name: "Acorn & Co", profile_id: ANA,
  shift_ends_at: est("2027-01-17", "18:30"), ...over,
});
const charge = (key: string, over: Partial<ChargeRow> = {}): ChargeRow => ({
  charge_key: key, card4: "0001", charged_on: "2027-01-17", merchant: "Corner Grocer", amount_cents: 1078, resolved_at: null, reminder_id: null, ...over,
});
const photo = (over: Partial<Slack.SlackFile> = {}): Slack.SlackFile => ({
  id: "F1", name: "slip.jpg", mimetype: "image/jpeg", size: 3, url_private_download: "https://files.slack.com/F1", ...over,
});

beforeEach(() => {
  msgs = []; mail = []; out = []; err = []; seq = 0;
  mailDown = false; nextPost = null; threadRefused = false;
  fileAnswer = () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/jpeg" } });
  db = memoryReceiptReminderStore({
    clock: () => clock,
    persons: [
      { id: ANA, full_name: "Ana Able", preferred_name: null, email: "ana@example.test" },
      { id: BEN, full_name: "Ben Baker", preferred_name: null, email: "ben@example.test" },
    ],
    holders: [{ id: ANA, company_card4: null, manager: true }, { id: BEN, company_card4: null, manager: true }],
  });
  globalThis.fetch = slackHttp as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

// ---- mileage ----------------------------------------------------------------------

test("mileage is asked for once, an hour after the event ends", async () => {
  db.crew = [crew()];
  assert.equal(await tick("2027-01-17", "17:55"), 0);
  assert.equal(posts().length, 0);
  await tick("2027-01-17", "18:00");
  await tick("2027-01-17", "18:05");
  assert.equal(posts().length, 1);
  assert.equal(posts()[0].channel, EVENT_PREP);
  assert.equal(
    posts()[0].text,
    "<@U0ANA> thanks for working Acorn &amp; Co today! If you drove your own car, please add your mileage in " +
      "<https://time.withers-ventures.com/reimbursements|Withers Time, under Reimbursements>. Add any tolls or parking there too.\n" +
      "If you didn't drive, or something isn't working, just reply here.",
  );
});

test("an ask that would land after 9pm waits for 10am", async () => {
  db.crew = [crew({ start_time: "20:30", end_time: "21:30" })];
  await tick("2027-01-17", "22:35");
  await tick("2027-01-18", "09:55");
  assert.equal(posts().length, 0);
  await tick("2027-01-18", "10:00");
  assert.match(posts()[0].text, /thanks for working Acorn &amp; Co yesterday!/);
});

test("an event ending past midnight is asked about at 10am that morning", async () => {
  db.crew = [crew({ start_time: "22:00", end_time: "00:30" })];
  await tick("2027-01-17", "12:00"); // the event is still to come
  await tick("2027-01-18", "09:00");
  assert.equal(posts().length, 0);
  await tick("2027-01-18", "10:00");
  assert.equal(posts().length, 1);
});

test("two events in a day are one ask, after the last; a deal with no end time uses the shift's", async () => {
  db.crew = [crew({ deal_id: 2, name: null, start_time: null, end_time: null }), crew()];
  await tick("2027-01-17", "18:05");
  assert.equal(posts().length, 0);
  await tick("2027-01-17", "19:30");
  assert.equal(posts().length, 1);
  assert.match(posts()[0].text, /working Acorn &amp; Co and the catering event today/);
  assert.deepEqual(db.rows[0].deal_ids, [1, 2]);
});

test("a form already in means no ask, and only that person's form counts", async () => {
  db.crew = [crew(), crew({ profile_id: BEN })];
  db.filed = [{ deal_id: 1, profile_id: BEN }];
  await tick("2027-01-17", "18:00");
  assert.equal(posts().length, 1);
  assert.match(posts()[0].text, /^<@U0ANA>/);
});

test("an ask that lands at 9pm still goes out that night; one at 9:30pm waits", async () => {
  db.crew = [crew({ end_time: "20:00" }), crew({ profile_id: BEN, deal_id: 2, end_time: "20:30" })];
  await tick("2027-01-17", "21:00");
  await tick("2027-01-17", "21:30");
  assert.deepEqual(posts().map((p) => p.text.split(" ")[0]), ["<@U0ANA>"]);
  await tick("2027-01-18", "10:00");
  assert.ok(posts().some((p) => p.text.startsWith("<@U0BEN> thanks for working")));
});

test("someone else's form, or a form for another event, does not settle an ask", async () => {
  db.crew = [crew()];
  await tick("2027-01-17", "18:00");
  db.filed = [{ deal_id: 1, profile_id: BEN }, { deal_id: 7, profile_id: ANA }];
  await tick("2027-01-18", "10:00");
  assert.equal(db.rows[0].closed_how, null);
  assert.match(posts()[1].text, /I don't see your mileage/);
});

test("a form for one day does not stop the ask for another day", async () => {
  db.crew = [crew(), crew({ deal_id: 2, event_date: "2027-01-18", name: "Test Hall" })];
  db.filed = [{ deal_id: 2, profile_id: ANA }];
  await tick("2027-01-18", "18:00");
  assert.equal(posts().length, 1);
  assert.match(posts()[0].text, /thanks for working Acorn &amp; Co yesterday!/);
});

test("a form that arrives later settles the ask with nothing said", async () => {
  db.crew = [crew()];
  await tick("2027-01-17", "18:00");
  db.filed = [{ deal_id: 1, profile_id: ANA }];
  await tick("2027-01-18", "10:00");
  assert.equal(posts().length, 1);
  assert.equal(db.rows[0].closed_how, "settled");
  assert.equal(db.rows[0].followup_outcome, "not_needed");
});

test("each day's ask is settled by its own form", async () => {
  db.crew = [crew(), crew({ deal_id: 2, event_date: "2027-01-18" })];
  await tick("2027-01-17", "18:00");
  await tick("2027-01-18", "18:00");
  db.filed = [{ deal_id: 2, profile_id: ANA }];
  await tick("2027-01-18", "18:05");
  assert.deepEqual(db.rows.map((r) => [r.event_date, r.closed_how]), [["2027-01-17", null], ["2027-01-18", "settled"]]);
});

test("one follow-up in the thread at 10am the next day", async () => {
  db.crew = [crew()];
  await tick("2027-01-17", "18:00");
  await tick("2027-01-18", "09:55");
  assert.equal(posts().length, 1);
  await tick("2027-01-18", "10:00");
  await tick("2027-01-18", "10:05");
  await tick("2027-01-19", "10:00");
  assert.equal(posts().length, 2);
  assert.equal(posts()[1].thread_ts, posts()[0].ts);
  assert.match(posts()[1].text, /^<@U0ANA> I don't see your mileage for Acorn &amp; Co yet\./);
});

test("an answer stops the follow-up and is kept for the owner; the ask stays open", async () => {
  db.crew = [crew()];
  await tick("2027-01-17", "18:00");
  reply("U0ANA", "I rode with someone else");
  await tick("2027-01-18", "10:00");
  assert.equal(posts().length, 1);
  assert.deepEqual([db.rows[0].reply_by, db.rows[0].reply_text, db.rows[0].followup_outcome, db.rows[0].closed_how], ["Ana Able", "I rode with someone else", "not_needed", null]);
  reply("U0BEN", "She did");
  await tick("2027-01-18", "10:05");
  assert.equal(db.rows[0].reply_by, "Ben Baker");
});

test("events before the start day, and events the job missed by days, are not asked about", async () => {
  db.crew = [crew({ event_date: "2026-12-31" })];
  await tick("2027-01-01", "12:00");
  db.crew = [crew()];
  await tick("2027-01-21", "12:00");
  assert.equal(posts().length, 0);
  await tick("2027-01-20", "12:00");
  assert.match(posts()[0].text, /Acorn &amp; Co on Sun, Jan 17!/);
});

test("a mileage ask the job catches up on after 9pm waits for 10am", async () => {
  db.crew = [crew()]; // ends 17:00, due 18:00; the job is down until 23:00
  await tick("2027-01-17", "23:00");
  assert.equal(posts().length, 0);
  await tick("2027-01-18", "10:00");
  assert.equal(posts().length, 1);
});

test("a late follow-up is never posted at night", async () => {
  db.crew = [crew()];
  await tick("2027-01-17", "18:00");
  await tick("2027-01-18", "23:00");
  await tick("2027-01-19", "02:00");
  assert.equal(posts().length, 1);
  await tick("2027-01-19", "10:00");
  assert.equal(db.rows[0].followup_outcome, "expired");
});

test("crew a manager placed by hand on a Catering shift covering the event are asked too", async () => {
  const shift = { employee_id: BEN, starts_at: est("2027-01-17", "14:00"), ends_at: est("2027-01-17", "18:00"), position: "Catering", published: true, deal_id: null };
  db.crew = [crew()];
  db.placed = [{ ...shift, position: "PENN Opener" }, { ...shift, ends_at: est("2027-01-17", "16:00") }];
  await tick("2027-01-17", "18:00");
  assert.equal(posts().length, 1);
  db.placed = [shift];
  await tick("2027-01-17", "18:05");
  assert.match(posts()[1].text, /^<@U0BEN> thanks for working Acorn/);
});

test("a shift that starts late in the evening is asked about that night", async () => {
  db.crew = [crew({ start_time: "19:15", end_time: "19:45" })];
  // 7:05pm in New York is already the next day in UTC.
  db.placed = [{ employee_id: BEN, starts_at: est("2027-01-17", "19:05"), ends_at: est("2027-01-17", "20:15"), position: "Catering", published: true, deal_id: null }];
  await tick("2027-01-17", "20:45");
  assert.deepEqual(posts().map((p) => p.text.split(" ")[0]).sort(), ["<@U0ANA>", "<@U0BEN>"]);
});

// ---- card receipts -------------------------------------------------------------------

test("a new charge is asked about in the managers' channel, by day only", async () => {
  db.charges = [charge("a"), charge("b", { merchant: "Ride <Co>", amount_cents: 123456, charged_on: "2027-01-18" })];
  await tick("2027-01-20", "07:15");
  assert.equal(posts().length, 0);
  await tick("2027-01-20", "09:00");
  await tick("2027-01-20", "09:05");
  assert.equal(posts().length, 1);
  assert.equal(posts()[0].channel, MANAGERS);
  assert.equal(
    posts()[0].text,
    "<@U0ANA> and <@U0BEN> we need the receipts for these card charges:\n" +
      "• Sun, Jan 17: Corner Grocer, $10.78, card ending 0001\n" +
      "• Mon, Jan 18: Ride &lt;Co&gt;, $1,234.56, card ending 0001\n" +
      "Please post a photo in this thread, one receipt per photo, or send it to receipts@withers-ventures.com. " +
      "For Uber or Lyft, send the full receipt, not the ride list.\n" +
      "If you don't have it, or it wasn't you, just reply here and say so.",
  );
});

test("a charge that appears at 9pm is asked about at 9am", async () => {
  db.charges = [charge("a")];
  await tick("2027-01-20", "21:00");
  assert.equal(posts().length, 0);
  await tick("2027-01-21", "09:00");
  assert.equal(posts().length, 1);
});

test("a charge made before the start day is not asked about", async () => {
  db.charges = [charge("a", { charged_on: "2026-12-31" }), charge("b", { charged_on: "2027-01-01", merchant: "Big Store" })];
  await tick("2027-01-03", "09:00");
  assert.equal(posts().length, 1);
  assert.match(posts()[0].text, /this card charge:\n• Fri, Jan 1: Big Store,/);
});

test("with no card start day, no charge is asked about; mileage still is", async () => {
  db.crew = [crew()];
  db.charges = [charge("a")];
  assert.equal(await tick("2027-01-17", "18:00", [], { RECEIPT_REMINDERS_CARDS_SINCE: undefined }), 0);
  assert.equal(await tick("2027-01-17", "18:05", [], { RECEIPT_REMINDERS_CARDS_SINCE: "" }), 0); // as the bj-box unit sets it
  assert.deepEqual(posts().map((p) => p.channel), [EVENT_PREP]);
});

test("charges go by the card start day and events by theirs, whichever is first", async () => {
  db.crew = [crew()];
  db.charges = [charge("a")];
  await tick("2027-01-18", "10:00", [], { RECEIPT_REMINDERS_CARDS_SINCE: "2027-01-18" });
  assert.deepEqual(posts().map((p) => p.channel), [EVENT_PREP]);

  db.crew = [crew({ profile_id: BEN })];
  await tick("2027-01-18", "10:05", [], { RECEIPT_REMINDERS_SINCE: "2027-01-18", RECEIPT_REMINDERS_CARDS_SINCE: "2027-01-17" });
  assert.deepEqual(posts().map((p) => p.channel), [EVENT_PREP, MANAGERS]);
});

test("a card ask already out is still followed up and settled with no card start day", async () => {
  const noCards = { RECEIPT_REMINDERS_CARDS_SINCE: undefined };
  db.charges = [charge("a")];
  await tick("2027-01-20", "09:00");
  await tick("2027-01-21", "10:00", [], noCards);
  assert.equal(posts().length, 2);
  assert.equal(posts()[1].thread_ts, posts()[0].ts);
  assert.match(posts()[1].text, /Sun, Jan 17: Corner Grocer/);
  db.charges[0].resolved_at = "2027-01-21T16:00:00Z";
  await tick("2027-01-21", "12:00", [], noCards);
  assert.equal(db.rows[0].closed_how, "settled");
});

test("a card start day that is not a day stops the run, mileage included", async () => {
  db.crew = [crew()];
  assert.equal(await tick("2027-01-18", "10:00", [], { RECEIPT_REMINDERS_CARDS_SINCE: "soon" }), 2);
  assert.match(err.join("\n"), /RECEIPT_REMINDERS_CARDS_SINCE is not a day/);
  assert.equal(posts().length, 0);
});

test("a card holder who is not a manager is not asked about a card in nobody's name", async () => {
  db.holders = [{ id: ANA, company_card4: null, manager: true }, { id: BEN, company_card4: "0002", manager: false }];
  db.charges = [charge("a")];
  await tick("2027-01-20", "09:00");
  assert.match(posts()[0].text, /^<@U0ANA> we need/);
});

test("a charge on someone's own card asks only them", async () => {
  db.holders[0].company_card4 = "0002";
  db.charges = [charge("a", { card4: "0002" }), charge("b")];
  await tick("2027-01-20", "09:00");
  assert.deepEqual(posts().map((p) => p.text.split(" we need the receipt for this card charge:")[0]), ["<@U0ANA>", "<@U0ANA> and <@U0BEN>"]);
});

test("the follow-up lists only what is still missing, and the ask settles when the books do", async () => {
  db.charges = [charge("a"), charge("b", { merchant: "Big Store" })];
  await tick("2027-01-20", "09:00");
  db.charges[0].resolved_at = "2027-01-20T12:00:00Z";
  await tick("2027-01-21", "10:00");
  assert.match(posts()[1].text, /still missing:\n• Sun, Jan 17: Big Store, \$10\.78, card ending 0001\nPlease/);
  assert.equal(db.rows[0].closed_how, null);
  db.charges[1].resolved_at = "2027-01-22T12:00:00Z";
  await tick("2027-01-22", "10:00");
  assert.equal(db.rows[0].closed_how, "settled");
});

test("nobody to ask is a failure, not silence", async () => {
  db.holders = [];
  db.charges = [charge("a")];
  assert.equal(await tick("2027-01-20", "09:00"), 1);
  assert.match(err[0], /nobody to ask about 1/);
});

// ---- photos ---------------------------------------------------------------------------

test("a photo in the thread goes to receipts@ once, and stops the follow-up", async () => {
  db.charges = [charge("a")];
  await tick("2027-01-20", "09:00");
  reply("U0BEN", "", [photo()]);
  await tick("2027-01-20", "09:05");
  await tick("2027-01-21", "10:00");
  assert.equal(mail.length, 1);
  assert.deepEqual([mail[0].to, mail[0].from, mail[0].subject, mail[0].body], [["receipts@withers-ventures.com"], "bot@example.test", "Receipt photo", "Receipt photo from Ben Baker.\n"]);
  assert.deepEqual(mail[0].attachment, { filename: "slip.jpg", mimetype: "image/jpeg", bytes: new Uint8Array([1, 2, 3]) });
  assert.deepEqual(posts().slice(1).map((p) => p.text), ["Got it, thanks! I sent that on to the receipts inbox."]);
  assert.equal(db.rows[0].reply_text, "(a photo)");
});

test("a PDF receipt is sent on like a photo", async () => {
  db.charges = [charge("a")];
  await tick("2027-01-20", "09:00");
  reply("U0BEN", "", [photo({ name: "ride.pdf", mimetype: "application/pdf" })]);
  await tick("2027-01-20", "09:05");
  assert.deepEqual(mail.map((m) => [m.attachment.filename, m.attachment.mimetype]), [["ride.pdf", "application/pdf"]]);
});

test("a photo the email could not carry is sent on the next tick", async () => {
  db.charges = [charge("a")];
  await tick("2027-01-20", "09:00");
  reply("U0BEN", "", [photo()]);
  mailDown = true;
  assert.equal(await tick("2027-01-20", "09:05"), 1);
  mailDown = false;
  assert.equal(await tick("2027-01-20", "09:10"), 0);
  assert.equal(mail.length, 1);
});

for (const [why, file, answer] of [
  ["a video", { mimetype: "video/mp4" }, null],
  ["a deleted file", { url_private_download: undefined }, null],
  ["a file too big to email", { size: 18 * 1024 * 1024 }, null],
  ["a file gone from Slack", {}, () => new Response("", { status: 404 })],
] as [string, Partial<Slack.SlackFile>, (() => Response) | null][])
  test(`${why} is answered once with where to send it`, async () => {
    assert.ok(MAX_FILE_BYTES < 18 * 1024 * 1024);
    if (answer) fileAnswer = answer;
    db.charges = [charge("a")];
    await tick("2027-01-20", "09:00");
    reply("U0BEN", "", [photo(file)]);
    await tick("2027-01-20", "09:05");
    await tick("2027-01-20", "09:10");
    assert.equal(mail.length, 0);
    assert.deepEqual(
      posts().slice(1).map((p) => [p.thread_ts, p.text]),
      [[posts()[0].ts, "I couldn't open that file. Please email it to receipts@withers-ventures.com instead."]],
    );
  });

test("Slack's sign-in page or no answer instead of the photo is a failure, tried again", async () => {
  db.charges = [charge("a")];
  await tick("2027-01-20", "09:00");
  reply("U0BEN", "", [photo()]);
  const good = fileAnswer;
  fileAnswer = () => new Response("<html>", { headers: { "content-type": "text/html" } });
  assert.equal(await tick("2027-01-20", "09:05"), 1);
  assert.match(err[0], /files:read/);
  fileAnswer = () => { throw new Error("reset"); };
  assert.equal(await tick("2027-01-20", "09:10"), 1);
  fileAnswer = () => new Response("down", { status: 503 });
  assert.equal(await tick("2027-01-20", "09:15"), 1);
  assert.equal(mail.length, 0);
  fileAnswer = good;
  await tick("2027-01-20", "09:20");
  assert.equal(mail.length, 1);
});

// ---- never twice, never stuck -----------------------------------------------------------

test("a refused post is tried again; one Slack never answered is not", async () => {
  db.charges = [charge("a")];
  nextPost = "refused";
  assert.equal(await tick("2027-01-20", "09:00"), 1);
  await tick("2027-01-20", "09:05");
  assert.equal(posts().length, 1);

  db.charges.push(charge("b"));
  nextPost = "silent";
  assert.equal(await tick("2027-01-20", "09:10"), 1);
  await tick("2027-01-20", "09:15");
  assert.equal(posts().length, 1);
  await tick("2027-03-10", "09:00"); // 45 days on, both are closed
  assert.deepEqual(db.rows.map((r) => r.closed_how), ["expired", "expired"]);
});

test("two runs at the same moment post, follow up and send a photo on once", async () => {
  const both = async (day: string, hhmm: string) => assert.deepEqual(await Promise.all([tick(day, hhmm), tick(day, hhmm)]), [0, 0]);
  db.crew = [crew()];
  await both("2027-01-17", "18:00");
  assert.equal(posts().length, 1);
  await both("2027-01-18", "10:00");
  assert.equal(posts().length, 2);
  reply("U0ANA", "", [photo()]);
  await both("2027-01-18", "10:05");
  assert.equal(mail.length, 1);
  assert.equal(posts().length, 3); // the photo's thanks
});

test("a refused follow-up is tried again; one Slack never answered is not", async () => {
  db.crew = [crew(), crew({ profile_id: BEN })];
  await tick("2027-01-17", "18:00");
  nextPost = "refused";
  assert.equal(await tick("2027-01-18", "10:00"), 1);
  nextPost = "silent";
  assert.equal(await tick("2027-01-18", "10:05"), 1);
  await tick("2027-01-18", "10:10");
  assert.deepEqual(db.rows.map((r) => r.followup_outcome).sort(), ["failed", "sent"]);
  assert.equal(posts().length, 3);
});

test("a follow-up more than a day late is dropped, and old threads are not read", async () => {
  db.charges = [charge("a")];
  await tick("2027-01-20", "09:00");
  await tick("2027-01-22", "10:00");
  assert.equal(db.rows[0].followup_outcome, "expired");
  reply("U0BEN", "found it", [photo()]);
  await tick("2027-02-01", "10:00");
  assert.equal(mail.length, 0);
});

test("an unreadable thread holds the follow-up instead of nagging someone who answered", async () => {
  db.crew = [crew()];
  await tick("2027-01-17", "18:00");
  threadRefused = true;
  assert.equal(await tick("2027-01-18", "10:00"), 1);
  assert.match(err[0], /missing_scope/);
  assert.equal(posts().length, 1);
});

// ---- the command --------------------------------------------------------------------------

test("a dry run at another moment prints the posts and changes nothing", async () => {
  db.crew = [crew()];
  db.charges = [charge("a")];
  assert.equal(await tick("2027-01-01", "12:00", ["--dry-run", "--at", est("2027-01-17", "18:00")]), 0);
  assert.equal(posts().length + db.writes, 0);
  assert.ok(out.some((l) => l.includes("thanks for working Acorn")) && out.some((l) => l.includes("we need the receipt for this card charge")));

  await tick("2027-01-17", "18:00");
  const before = db.writes;
  reply("U0ANA", "", [photo()]);
  await tick("2027-01-17", "18:05", ["--dry-run"]);
  assert.ok(out.some((l) => l.includes("photo F1 would go to receipts@")));
  msgs.pop();
  await tick("2027-01-18", "10:00", ["--dry-run"]);
  assert.ok(out.some((l) => l.includes("I don't see your mileage")));
  db.filed = [{ deal_id: 1, profile_id: ANA }];
  await tick("2027-01-18", "10:00", ["--dry-run"]);
  assert.equal(db.writes, before);
  assert.equal(mail.length, 0);
});

test("either channel can be moved", async () => {
  db.crew = [crew()];
  db.charges = [charge("a")];
  await tick("2027-01-17", "18:00", [], { RECEIPT_REMINDERS_EVENT_CHANNEL: "C0TESTEVENT", RECEIPT_REMINDERS_MANAGERS_CHANNEL: "C0TESTMGRS" });
  assert.deepEqual(posts().map((p) => p.channel), ["C0TESTEVENT", "C0TESTMGRS"]);
});

test("the command says what is missing", async () => {
  assert.equal(await tick("2027-01-17", "12:00", ["--now"]), 2);
  assert.equal(await tick("2027-01-17", "12:00", ["--dry-run", "--at", "soon"]), 2);
  assert.equal(await tick("2027-01-17", "12:00", ["--at", est("2027-01-17", "18:00")]), 2);
  assert.equal(await tick("2027-01-17", "12:00", [], { DATABASE_URL: "" }), 2);
  assert.equal(await tick("2027-01-17", "12:00", [], { RECEIPT_REMINDERS_SINCE: "January" }), 2);
  db.migrated_ = false;
  assert.equal(await tick("2027-01-17", "12:00"), 1);
  assert.match(err.at(-1)!, /migration 67/);
  const bare = { env: { DATABASE_URL: "x", RECEIPT_REMINDERS_SINCE: "2027-01-01" }, now: () => new Date(0), slackFor: receiptSlack, sendMail: async () => {}, out: () => {}, err: (l: string) => void err.push(l) };
  assert.equal(await runReceiptReminderCli([], { ...bare, openStore: async (_d, fn) => fn(db, { secret: async () => null }) }), 1);
  assert.match(err.at(-1)!, /Vault has no slack_receipts_bot_token/);
  assert.equal(await runReceiptReminderCli([], { ...bare, openStore: async () => { throw new Error("no route"); } }), 1);
  assert.match(err.at(-1)!, /could not be used: no route/);
});
