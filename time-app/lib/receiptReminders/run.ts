// The receipt reminders in Slack, one pass (withers-ventures-home #994). The
// bj-box job (scripts/receipt-reminders.ts at the crm-app root, through cli.ts)
// runs it every 5 minutes from a systemd timer. Who and when: plan.ts. The
// words: message.ts. The database: store.ts.
//
// Two asks: a mileage form, in #event-prep, from whoever worked an event and has
// a car; and the receipt for a card charge, in #managers-chat, once the daily
// bookkeeping pass says the charge is waiting for one (receipt_charges).
//
// WHAT ENDS AN ASK. A mileage ask is settled by a form or ride record for any
// of the day's events; a card ask when the books stop waiting on every charge in
// it. Neither needs anything to happen in Slack. An answer or a photo in the
// thread stops the follow-up; the ask stays open until it is settled, and the
// owner's email (bj-finance modules/receipt_followup.py) carries it from day 3.
//
// ONCE EACH. A reminder is recorded BEFORE it is posted (unique subject_key). If
// Slack refuses the post, the record goes and the next tick tries again; if
// Slack does not answer, the record stays, so a post that may have gone out is
// never repeated. Follow-ups are claimed the same way. A photo is recorded before
// it is emailed too, but an email that fails or gets no answer is sent again.
//
// DRY RUN. Everything is read and nothing is posted, emailed or written.

import { addDays, nyWallClock } from "../coverage";
import { isHumanPostAfter } from "../cashCount/slack";
import { eventReadRange } from "../handPlacedCrew";
import { PeopleResolver } from "../slackPeople";
import { PHOTO_SENT, PHOTO_UNREADABLE, cardFollowup, cardPost, mileageFollowup, mileagePost } from "./message";
import { ASK_DAYS, KEEP_OPEN_DAYS, THREAD_DAYS, askHours, cardAsks, cardHours, daysSince, followupStep, hasForm, mileageAsks } from "./plan";
import type { ReceiptSlack, SlackFile, ThreadMessage } from "./slack";
import type { ChargeRow, NewReminder, ReceiptReminderStore, ReminderRow } from "./store";

export const EVENT_CHANNEL = "C0B5Q5B1JP4"; // #event-prep
export const MANAGERS_CHANNEL = "C0B5N3P78MU"; // #managers-chat
const REPLY_MAX = 300;

export type ReceiptPhoto = { filename: string; mimetype: string; bytes: Uint8Array; postedBy: string };

export type RunDeps = {
  /** The tick's instant (ms). */
  now: number;
  store: ReceiptReminderStore;
  slack: ReceiptSlack;
  /** Emails one photo to receipts@. */
  sendPhoto: (photo: ReceiptPhoto) => Promise<void>;
  /** Events before this day (YYYY-MM-DD) are never asked about. */
  since: string;
  /** Charges before this day are never asked about; with no day, no charge is. */
  cardsSince?: string;
  eventChannel?: string;
  managersChannel?: string;
  dryRun?: boolean;
};

export type RunResult =
  | { status: "not_migrated" }
  | {
      status: "ran";
      /** "2027-01-17 22:30", New York. */
      at: string;
      done: string[];
      errors: string[];
      /** Dry run only: what would be posted. */
      messages: { what: string; text: string }[];
    };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function runReceiptReminders(deps: RunDeps): Promise<RunResult> {
  const { now, store, slack } = deps;
  if (!(await store.migrated())) return { status: "not_migrated" };
  const nowIso = new Date(now).toISOString();
  const wall = nyWallClock(nowIso);
  const hhmm = `${String(Math.floor(wall.minutes / 60)).padStart(2, "0")}:${String(wall.minutes % 60).padStart(2, "0")}`;
  const result: Extract<RunResult, { status: "ran" }> = { status: "ran", at: `${wall.date} ${hhmm}`, done: [], errors: [], messages: [] };
  const people = new PeopleResolver(store, slack);

  const attempt = async (what: string, step: () => Promise<void>) => {
    try {
      await step();
    } catch (e) {
      result.errors.push(`${what}: ${errText(e)}`);
    }
  };

  // ---- the asks already out ---------------------------------------------------
  await attempt("open reminders", async () => {
    const rows = await store.open();
    const charges = await store.chargesOf(rows.filter((r) => r.kind === "card").map((r) => r.id));
    const forms = await store.forms(rows.flatMap((r) => r.deal_ids));
    const files = new Set(await store.files(rows.map((r) => r.id)));
    for (const row of rows) {
      const mine = charges.filter((c) => c.reminder_id === row.id);
      const settled =
        row.kind === "card"
          ? mine.every((c) => c.resolved_at !== null)
          : hasForm(forms, row.profile_ids[0], row.deal_ids);
      await attempt(row.subject_key, () => tend(row, settled, mine.filter((c) => c.resolved_at === null), files));
    }
  });

  async function tend(row: ReminderRow, settled: boolean, waiting: ChargeRow[], files: Set<string>) {
    const age = daysSince(Date.parse(row.posted_at ?? row.claimed_at), now);
    if (settled || age >= KEEP_OPEN_DAYS) {
      const how = settled ? "settled" : "expired";
      if (!deps.dryRun) {
        if (row.followup_outcome === null) await store.claimFollowup(row.id, "not_needed", nowIso);
        await store.close(row.id, how, nowIso);
      }
      result.done.push(`${how} ${row.subject_key}`);
      return;
    }
    if (!row.post_ts || !row.posted_at) return; // unknown whether it posted
    const answered = age < THREAD_DAYS ? await readThread(row, row.post_ts, files) : row.replied_at !== null;
    if (row.followup_outcome !== null) return;

    const step = followupStep(Date.parse(row.posted_at), now);
    if (answered || step === "expired") {
      const outcome = answered ? "not_needed" : "expired";
      if (!deps.dryRun) await store.claimFollowup(row.id, outcome, nowIso);
      result.done.push(`follow-up ${outcome} ${row.subject_key}`);
      return;
    }
    if (step === "wait") return;
    const to = await people.fromRow(row);
    const text = row.kind === "card" ? cardFollowup(to, waiting) : mileageFollowup(to, row.label);
    if (deps.dryRun) {
      result.messages.push({ what: `follow-up for ${row.subject_key}`, text });
      return;
    }
    if (!(await store.claimFollowup(row.id, "sending", nowIso))) return; // another tick has it
    let sent;
    try {
      sent = await slack.postMessage(row.channel_id, text, row.post_ts);
    } catch (e) {
      await store.settleFollowup(row.id, { followup_outcome: "failed" });
      throw e;
    }
    if (!sent.ok) {
      await store.settleFollowup(row.id, { followup_outcome: null });
      throw new Error(`Slack refused the follow-up (${sent.error})`);
    }
    await store.settleFollowup(row.id, { followup_outcome: "sent", followup_ts: sent.value });
    result.done.push(`follow-up sent ${row.subject_key}`);
  }

  /** Records the latest answer and sends on new photos. True when anyone has answered. */
  async function readThread(row: ReminderRow, postTs: string, files: Set<string>): Promise<boolean> {
    const got = await slack.replies(row.channel_id, postTs);
    if (!got.ok) throw new Error(`Slack would not show the thread (${got.error})`);
    const replies = (got.value as ThreadMessage[]).filter((m) => isHumanPostAfter(m, postTs));
    if (replies.length === 0) return row.replied_at !== null;

    const latest = replies.reduce((a, b) => (Number(b.ts) > Number(a.ts) ? b : a));
    const repliedAt = new Date(Math.floor(Number(latest.ts) * 1000)).toISOString();
    if (!deps.dryRun && (row.replied_at === null || Date.parse(repliedAt) > Date.parse(row.replied_at))) {
      const text = latest.text?.trim() || "(a photo)";
      await store.recordReply(row.id, { replied_at: repliedAt, reply_by: await people.nameOf(latest.user!), reply_text: text.slice(0, REPLY_MAX) });
      result.done.push(`answer recorded ${row.subject_key}`);
    }
    for (const m of replies)
      for (const f of m.files ?? []) if (!files.has(f.id)) await attempt(`photo ${f.id}`, () => passOn(row, postTs, m.user!, f));
    return true;
  }

  async function passOn(row: ReminderRow, postTs: string, user: string, file: SlackFile) {
    if (deps.dryRun) {
      result.messages.push({ what: `photo ${file.id} would go to receipts@`, text: file.name ?? file.id });
      return;
    }
    const got = await slack.download(file);
    if (!(await store.claimFile(file.id, row.id))) return; // another tick has it
    if (got.ok) {
      try {
        await deps.sendPhoto({ filename: file.name ?? file.id, mimetype: file.mimetype!, bytes: got.bytes, postedBy: await people.nameOf(user) });
      } catch (e) {
        await store.dropFile(file.id); // tried again next tick: a second copy is dropped by the receipt queue, a lost one is not
        throw e;
      }
    }
    await store.settleFile(file.id, got.ok ? "sent" : "unreadable");
    result.done.push(`photo ${file.id} ${got.ok ? "sent to receipts@" : "could not be opened"}`);
    const said = await slack.postMessage(row.channel_id, got.ok ? PHOTO_SENT : PHOTO_UNREADABLE, postTs);
    if (!said.ok) throw new Error(`Slack refused the answer (${said.error})`);
  }

  // ---- new asks -----------------------------------------------------------------
  async function ask(row: Omit<NewReminder, "slack_user_ids">, charges: ChargeRow[], words: (to: { token: string }[]) => string) {
    const to = await people.forProfiles(row.profile_ids);
    const text = words(to);
    if (deps.dryRun) {
      result.messages.push({ what: `post for ${row.subject_key}`, text });
      return;
    }
    const id = await store.claim({ ...row, slack_user_ids: to.map((t) => t.slackId) }, charges.map((c) => c.charge_key));
    if (id === null) return; // another tick has it
    const posted = await slack.postMessage(row.channel_id, text); // no answer: the record stays, so it is never posted twice
    if (!posted.ok) {
      await store.drop(id);
      throw new Error(`Slack refused the post (${posted.error})`);
    }
    await store.markPosted(id, { post_ts: posted.value, posted_at: nowIso });
    result.done.push(`posted ${row.subject_key}`);
  }

  if (askHours(now))
    await attempt("mileage", async () => {
      const oldest = addDays(wall.date, -ASK_DAYS);
      const from = oldest > deps.since ? oldest : deps.since;
      const events = await store.events(from, wall.date);
      const shifts = await store.carShifts(eventReadRange(from).fromISO, eventReadRange(wall.date).toISO);
      const due = mileageAsks(events, shifts).filter((a) => a.dueAt <= now);
      const asked = new Set(await store.asked(due.map((a) => a.subjectKey)));
      const fresh = due.filter((a) => !asked.has(a.subjectKey));
      const forms = await store.forms(fresh.flatMap((a) => a.dealIds));
      for (const a of fresh) {
        if (hasForm(forms, a.profileId, a.dealIds)) continue; // already in
        const when = a.eventDate === wall.date ? "today" : a.eventDate === addDays(wall.date, -1) ? "yesterday" : a.eventDate;
        await attempt(a.subjectKey, () =>
          ask(
            {
              kind: "mileage",
              subject_key: a.subjectKey,
              event_date: a.eventDate,
              deal_ids: a.dealIds,
              label: a.label,
              profile_ids: [a.profileId],
              channel_id: deps.eventChannel || EVENT_CHANNEL,
            },
            [],
            (to) => mileagePost(to, a.label, when),
          ),
        );
      }
    });

  const { cardsSince } = deps;
  if (cardsSince && cardHours(now))
    await attempt("card charges", async () => {
      const charges = await store.newCharges(cardsSince);
      if (charges.length === 0) return;
      const asks = cardAsks(charges, await store.cardPeople());
      const reached = asks.reduce((n, a) => n + a.charges.length, 0);
      if (reached < charges.length) result.errors.push(`card charges: nobody to ask about ${charges.length - reached} (no card holder, no manager on the schedule)`);
      for (const a of asks) {
        await attempt(a.subjectKey, () =>
          ask(
            {
              kind: "card",
              subject_key: a.subjectKey,
              event_date: null,
              deal_ids: [],
              label: a.label,
              profile_ids: a.profileIds,
              channel_id: deps.managersChannel || MANAGERS_CHANNEL,
            },
            a.charges,
            (to) => cardPost(to, a.charges),
          ),
        );
      }
    });

  return result;
}
