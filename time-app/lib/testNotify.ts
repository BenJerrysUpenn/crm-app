// What My account says after "Send test notification" (app/api/test-notify).
// A send the provider refused reads differently from one that is switched off,
// because only the first needs someone to look at the Resend or Quo account.

import type { Channel } from "./notify.ts";

/** The part of the route's answer that this message is made from. */
export type TestNotifyResult = {
  hasEmail: boolean;
  hasPhone: boolean;
  sent_email: boolean;
  sent_sms: boolean;
  /** Channels where the send was tried and refused. */
  failed: Channel[];
};

export function testNotifyMessage(r: TestNotifyResult): string {
  const email = r.sent_email
    ? "sent"
    : !r.hasEmail
      ? "no email on file"
      : r.failed.includes("email")
        ? "Resend refused it"
        : "not sent (email not set up, or your email toggle is off)";
  const text = r.sent_sms
    ? "sent"
    : !r.hasPhone
      ? "no phone on file"
      : r.failed.includes("sms")
        ? "Quo refused it"
        : "not sent (texting is not on for your number yet, or your text toggle is off)";
  return `Bell: yes · Email: ${email} · Text: ${text}`;
}
