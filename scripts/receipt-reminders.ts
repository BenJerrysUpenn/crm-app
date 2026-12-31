// The receipt reminders in Slack (withers-ventures-home #994): a mileage form
// from whoever drove to a catering event, in #event-prep, and the receipt for a
// card charge, in #managers-chat. Runs every 5 minutes from
// bj-receipt-reminders.timer on bj-box (withers-ventures-home droplet/). All
// logic lives in time-app/lib/receiptReminders/; this file only wires it to the
// process.
//
//   npm run receipt-reminders -- --dry-run   # prints what it would post; posts and writes nothing
//   npm run receipt-reminders                # posts what is due
import { gmailApiSender } from "@/lib/gmailSend";
import { withPgReceiptReminderStore } from "@/lib/receiptRemindersPg";
import { runReceiptReminderCli } from "../time-app/lib/receiptReminders/cli";
import { receiptSlack } from "../time-app/lib/receiptReminders/slack";

runReceiptReminderCli(process.argv.slice(2), {
  env: process.env,
  now: () => new Date(),
  openStore: withPgReceiptReminderStore,
  slackFor: receiptSlack,
  sendMail: gmailApiSender(process.env),
  out: (line) => console.log(line),
  err: (line) => console.error(line),
}).then(
  (code) => process.exit(code),
  (e) => {
    console.error(`[receipt-reminders] ERROR: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  },
);
