// Which lane a mailbox belongs to: the one place the console decides it.
//
// Two different questions, so two functions:
//   handLane:  which lane a sending domain serves on the mailbox panels. Every
//              benjerryphilly domain is warm (the news mailboxes and the
//              hand-run benjerryphilly.com one); any other domain is cold.
//   loopLane:  which mailboxes the weekly loop's sender sends from, mirrored
//              from Catering-Manager outreach/mailbox_book.py (LANES): warm is
//              news.benjerryphilly.com only, cold is phillyicecreamcatering.com,
//              alina@ included since 2027-01-01. Anything else is not loop room.

const LOOP_WARM_DOMAIN = "news.benjerryphilly.com";
const LOOP_COLD_DOMAIN = "phillyicecreamcatering.com";

export function handLane(domain: string): "warm" | "cold" {
  return domain.toLowerCase().includes("benjerryphilly") ? "warm" : "cold";
}

export function loopLane(address: string): "warm" | "cold" | null {
  const a = address.trim().toLowerCase();
  if (a.endsWith(`@${LOOP_WARM_DOMAIN}`)) return "warm";
  if (a.endsWith(`@${LOOP_COLD_DOMAIN}`)) return "cold";
  return null;
}
