// The receipt reminders as a command (withers-ventures-home #994), for the
// 5-minute bj-receipt-reminders.timer on bj-box. scripts/receipt-reminders.ts
// wires it to Postgres (lib/receiptRemindersPg.ts), Slack (slack.ts) and the
// Gmail API (lib/gmailSend.ts); the tests wire it to stand-ins.
//
// Usage: receipt-reminders [--dry-run [--at <ISO instant>]]
//   DATABASE_URL              Postgres DSN for the Supabase project (required)
//   RECEIPT_REMINDERS_SINCE   YYYY-MM-DD; no event before it is asked about (required)
//   RECEIPT_REMINDERS_CARDS_SINCE
//                             the same for card charges; unset, none is asked about
//   RECEIPT_REMINDERS_FROM    the address photos are emailed from
//   RECEIPT_REMINDERS_EVENT_CHANNEL, RECEIPT_REMINDERS_MANAGERS_CHANNEL
//                             move a channel
//   OUTREACH_GMAIL_*          the Gmail API send credentials
//
// The Slack bot token comes from Supabase Vault at run time
// (slack_receipts_bot_token), over the same connection. It is never printed.
//
// --dry-run reads everything and prints what it would post; --at asks what it
// would do at another moment.
//
// Exit codes: 0 ran; 1 a failure (each printed); 2 bad usage.

import type { VaultReader } from "../cashCount/cli";
import { RECEIPTS_TO } from "../receiptsAddress";
import { runReceiptReminders, type ReceiptPhoto, type RunResult } from "./run";
import type { ReceiptSlack } from "./slack";
import type { ReceiptReminderStore } from "./store";

export const SLACK_TOKEN_SECRET = "slack_receipts_bot_token";

export type OpenReceiptReminderStore = <T>(dsn: string, fn: (store: ReceiptReminderStore, vault: VaultReader) => Promise<T>) => Promise<T>;

/** One email with one file on it. */
export type PhotoEmail = { from?: string; to: string[]; subject: string; body: string; attachment: Pick<ReceiptPhoto, "filename" | "mimetype" | "bytes"> };

export type ReceiptReminderCliDeps = {
  env: Record<string, string | undefined>;
  now: () => Date;
  openStore: OpenReceiptReminderStore;
  slackFor: (token: string) => ReceiptSlack;
  sendMail: (email: PhotoEmail) => Promise<void>;
  out: (line: string) => void;
  err: (line: string) => void;
};

const TAG = "[receipt-reminders]";
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const USAGE = "usage: receipt-reminders [--dry-run [--at <ISO instant>]]  (DATABASE_URL and RECEIPT_REMINDERS_SINCE must be set)";

export async function runReceiptReminderCli(argv: string[], deps: ReceiptReminderCliDeps): Promise<number> {
  const usage = (why: string) => {
    deps.err(`${TAG} ${why}. ${USAGE}`);
    return 2;
  };
  const env = (name: string) => deps.env[name]?.trim() || undefined;

  const dryRun = argv[0] === "--dry-run";
  const rest = dryRun ? argv.slice(1) : argv;
  let now = deps.now().getTime();
  if (dryRun && rest[0] === "--at" && rest.length === 2) {
    now = Date.parse(rest[1]);
    if (Number.isNaN(now)) return usage(`not an instant: ${rest[1]}`);
  } else if (rest.length) return usage(`unknown argument: ${rest[0]}`);
  const dsn = env("DATABASE_URL");
  if (!dsn) return usage("DATABASE_URL is not set");
  const since = env("RECEIPT_REMINDERS_SINCE");
  if (!since || !DAY.test(since)) return usage("RECEIPT_REMINDERS_SINCE is not a day");
  const cardsSince = env("RECEIPT_REMINDERS_CARDS_SINCE");
  if (cardsSince && !DAY.test(cardsSince)) return usage("RECEIPT_REMINDERS_CARDS_SINCE is not a day");

  let result: RunResult | null;
  try {
    result = await deps.openStore(dsn, async (store, vault) => {
      const token = await vault.secret(SLACK_TOKEN_SECRET);
      if (!token) return null;
      return runReceiptReminders({
        now,
        store,
        slack: deps.slackFor(token),
        since,
        cardsSince,
        dryRun,
        eventChannel: env("RECEIPT_REMINDERS_EVENT_CHANNEL"),
        managersChannel: env("RECEIPT_REMINDERS_MANAGERS_CHANNEL"),
        sendPhoto: (p) =>
          deps.sendMail({
            from: env("RECEIPT_REMINDERS_FROM"),
            to: [RECEIPTS_TO],
            // No vendor, amount or app name: the receipt processor reads those off the photo.
            subject: "Receipt photo",
            body: `Receipt photo from ${p.postedBy}.\n`,
            attachment: { filename: p.filename, mimetype: p.mimetype, bytes: p.bytes },
          }),
      });
    });
  } catch (e) {
    deps.err(`${TAG} ERROR: the database could not be used: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  if (!result) {
    deps.err(`${TAG} ERROR: Vault has no ${SLACK_TOKEN_SECRET}; nothing was posted`);
    return 1;
  }
  if (result.status === "not_migrated") {
    deps.err(`${TAG} ERROR: migration 67 (receipt_reminders) is not applied; nothing was posted`);
    return 1;
  }
  deps.out(`${TAG}${dryRun ? " DRY RUN:" : ""} ${result.at}: ${result.done.join("; ") || "nothing due"}`);
  for (const m of result.messages) {
    deps.out(`${TAG} ${m.what}:`);
    for (const line of m.text.split("\n")) deps.out(`  ${line}`);
  }
  for (const e of result.errors) deps.err(`${TAG} ERROR: ${e}`);
  return result.errors.length ? 1 : 0;
}
