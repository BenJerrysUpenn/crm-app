import { test } from "node:test";
import assert from "node:assert/strict";
import { testNotifyMessage } from "./testNotify.ts";

const base = { hasEmail: true, hasPhone: true, sent_email: false, sent_sms: false, failed: [] as string[] };

test("the test button says when the provider refused, and when nothing was tried", () => {
  for (const [result, email, text] of [
    [{ ...base, sent_email: true, sent_sms: true }, "sent", "sent"],
    [{ ...base, failed: ["email", "sms"] }, "Resend refused it", "Quo refused it"],
    [base, "not sent (email not set up, or your email toggle is off)", "not sent (texting is not on for your number yet, or your text toggle is off)"],
    [{ ...base, hasEmail: false, hasPhone: false }, "no email on file", "no phone on file"],
  ] as const)
    assert.equal(testNotifyMessage({ ...result, failed: [...result.failed] }), `Bell: yes · Email: ${email} · Text: ${text}`);
});
