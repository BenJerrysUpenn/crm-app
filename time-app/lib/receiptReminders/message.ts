// The words the receipt reminders post, as the owner approves them. Fixed text:
// no AI writes these. Slack's <url|text> is a link.

import { RECEIPTS_TO } from "../receiptsAddress";
import { joinTokens, type Addressee } from "../cashCount/message";
import type { ChargeRow } from "./store";

export const FORM_URL = "https://time.withers-ventures.com/reimbursements";

const WEEKDAY = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
/** "Thu, Dec 17" from "2026-12-17". */
const dayText = (date: string) => WEEKDAY.format(new Date(`${date}T00:00:00Z`));
/** Slack reads &, < and > as markup. */
export const plain = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const dollars = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;

/** "Thu, Dec 17: Acme, $10.78, card ending 0000". */
function chargeLine(c: ChargeRow): string {
  return `• ${dayText(c.charged_on)}: ${plain(c.merchant)}, ${dollars(c.amount_cents)}, card ending ${c.card4}`;
}

/** `when`: "today", "yesterday" or the event's date (YYYY-MM-DD). */
export function mileagePost(to: Addressee[], label: string, when: string): string {
  const day = when === "today" || when === "yesterday" ? when : `on ${dayText(when)}`;
  return (
    `${joinTokens(to)} thanks for working ${plain(label)} ${day}! If you drove your own car, please add your mileage ` +
    `in <${FORM_URL}|Withers Time, under Reimbursements>. Add any tolls or parking there too.\n` +
    `If you didn't drive, or something isn't working, just reply here.`
  );
}

export function mileageFollowup(to: Addressee[], label: string): string {
  return (
    `${joinTokens(to)} I don't see your mileage for ${plain(label)} yet. Please add it in ` +
    `<${FORM_URL}|Withers Time>, or reply here if you didn't drive.`
  );
}

export function cardPost(to: Addressee[], charges: ChargeRow[]): string {
  const one = charges.length === 1;
  return (
    `${joinTokens(to)} we need the receipt${one ? "" : "s"} for ${one ? "this card charge" : "these card charges"}:\n` +
    `${charges.map(chargeLine).join("\n")}\n` +
    `Please post a photo in this thread, one receipt per photo, or send it to ${RECEIPTS_TO}. ` +
    `For Uber or Lyft, send the full receipt, not the ride list.\n` +
    `If you don't have it, or it wasn't you, just reply here and say so.`
  );
}

export function cardFollowup(to: Addressee[], charges: ChargeRow[]): string {
  return (
    `${joinTokens(to)} still missing:\n${charges.map(chargeLine).join("\n")}\n` +
    `Please post the photo here or send it to ${RECEIPTS_TO}. If you don't have it, just say so.`
  );
}

export const PHOTO_SENT = "Got it, thanks! I sent that on to the receipts inbox.";
export const PHOTO_UNREADABLE = `I couldn't open that file. Please email it to ${RECEIPTS_TO} instead.`;
