import type { SupabaseClient } from "@supabase/supabase-js";
import { TERMINAL_STAGES } from "@/lib/stages";
import type { CallDeskRow } from "@/lib/callDesk/types";

// The call desk and snoozed deals (withers-ventures-home #777, human ruling
// 2026-12-01): a prospect leaves the call queue only when EVERY deal they have
// in progress is snoozed. A customer with two events, one ready to book and
// one snoozed until spring, stays on the desk. A search still finds a snoozed
// prospect, shown greyed.
//
// Prospects and deals meet by email, as call_desk_queue's own last_deal join
// does (lower(btrim(email))). The view itself is not redefined for this: two
// small reads of deals in the queue route mark the rows instead. Snoozed deals
// are few, so the reads are too.

export type InProgressDeal = {
  contact_email: string | null;
  stage: string;
  snoozed_until: string | null;
};

const norm = (email: string | null | undefined) => (email ?? "").trim().toLowerCase();

/**
 * The emails whose every deal in progress (`deals`: not archived, not in a
 * terminal stage) is an Open deal asleep on `todayYmd` (Eastern YYYY-MM-DD).
 */
export function snoozedEmails(deals: InProgressDeal[], todayYmd: string): Set<string> {
  const allAsleep = new Map<string, boolean>();
  for (const deal of deals) {
    const email = norm(deal.contact_email);
    if (!email) continue;
    const asleep =
      deal.stage === "Open" && deal.snoozed_until != null && deal.snoozed_until > todayYmd;
    allAsleep.set(email, (allAsleep.get(email) ?? true) && asleep);
  }
  return new Set([...allAsleep].filter(([, asleep]) => asleep).map(([email]) => email));
}

/**
 * Read the snoozed prospects' emails: first the Open deals asleep today, then
 * every deal in progress for those emails. Any failed read names nobody, so a
 * lookup error never takes a prospect off the desk.
 */
export async function loadSnoozedEmails(
  supabase: SupabaseClient,
  todayYmd: string,
): Promise<Set<string>> {
  const asleep = await supabase
    .from("deals")
    .select("contact_email")
    .eq("archived", 0)
    .eq("stage", "Open")
    .gt("snoozed_until", todayYmd);
  if (asleep.error) return new Set();
  // PostgREST's or= takes a comma list of quoted values; an email holding a
  // double quote cannot be written into it, and is left awake.
  const emails = [
    ...new Set(
      ((asleep.data ?? []) as { contact_email: string | null }[])
        .map((r) => norm(r.contact_email))
        .filter((e) => e !== "" && !e.includes('"')),
    ),
  ];
  if (emails.length === 0) return new Set();
  const terminal = [...TERMINAL_STAGES].map((s) => `"${s}"`).join(",");
  const all = await supabase
    .from("deals")
    .select("contact_email, stage, snoozed_until")
    .eq("archived", 0)
    .not("stage", "in", `(${terminal})`)
    .or(emails.map((e) => `contact_email.ilike."${e}"`).join(","));
  if (all.error) return new Set();
  return snoozedEmails((all.data ?? []) as InProgressDeal[], todayYmd);
}

/** The queue rows, each marked `snoozed` when its email is in `emails`. */
export function markSnoozed(rows: CallDeskRow[], emails: Set<string>): CallDeskRow[] {
  return rows.map((r) => ({ ...r, snoozed: emails.has(norm(r.email)) }));
}

/** A snoozed row is off the queue unless a search is running. */
export function queueRowShows(row: CallDeskRow, search: string): boolean {
  return !row.snoozed || search.trim() !== "";
}
