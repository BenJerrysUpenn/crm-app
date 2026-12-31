// Text messages through Quo (withers-ventures-home #986). Quo is the business
// phone app: the same number takes calls, and a reply to any of these texts
// lands in the Quo inbox, where a person can answer it.
//
// Nothing is sent until three variables are set:
//   QUO_API_KEY          Workspace Settings -> API in Quo
//   QUO_PHONE_NUMBER_ID  the sending number's id (PN...), not the number itself
//   QUO_TEXT_TO          who may be texted: a comma-separated list of phone
//                        numbers. A number off the list is skipped, which is
//                        not a failure.
//
// There is no "text everyone" setting on purpose. /texts and /privacy promise
// that we only text people who agreed, and a manager can type a number on the
// Team page without its owner seeing the consent line. So list only people who
// agreed; texting all staff needs each person's agreement on record first.
//
// Quo refuses every text to a US number until its carrier registration is
// approved (400 "A2P Registration Not Approved"), and when the prepaid credits
// run out (402). Both come back as a failed send.
// API: https://www.quo.com/docs/2026-03-30/messages/send-a-message.md

const API_VERSION = "2026-03-30";
const MAX_CONTENT = 1600;

/** "skipped": texts are off, or this number is not on the list. */
export type TextResult = "sent" | "failed" | "skipped";

/** A phone number as staff type it, in the form Quo takes (+12155550101), or
 *  null when it is not a phone number. Ten digits are read as a US number. */
function toE164(input: string): string | null {
  const digits = input.replace(/\D/g, "");
  if (input.trim().startsWith("+")) return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return null;
}

export async function sendText(to: string, body: string): Promise<TextResult> {
  const key = process.env.QUO_API_KEY;
  const from = process.env.QUO_PHONE_NUMBER_ID;
  const allowed = process.env.QUO_TEXT_TO;
  if (!key || !from || !allowed) return "skipped";
  const number = toE164(to);
  if (number === null || !allowed.split(",").some((entry) => toE164(entry) === number)) return "skipped";
  try {
    const res = await fetch("https://api.quo.com/messages", {
      method: "POST",
      headers: {
        Authorization: key,
        "Quo-Api-Version": API_VERSION,
        "Content-Type": "application/json",
      },
      // "done" files the alert away in Quo; a reply reopens the conversation.
      body: JSON.stringify({ content: body.slice(0, MAX_CONTENT), from, to: [number], inboxStatus: "done" }),
    });
    if (res.ok) return "sent";
    // The status and Quo's own words tell a bad key from spent credits.
    console.error(`Quo refused a text: ${res.status} ${(await res.text()).slice(0, 300)}`);
    return "failed";
  } catch (error) {
    console.error("Could not reach Quo to send a text:", error);
    return "failed";
  }
}
