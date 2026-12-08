import type { SupabaseClient } from "@supabase/supabase-js";

// The non-form enquiry queue (withers-ventures-home #251 CH-22).
//
// A customer who emails catering@ in a brand-new thread — rather than using
// the corporate form or replying on a thread we already know — is matched on
// the catering keywords by the sweep and written to `non_form_candidates`
// (Catering-Manager migration 031, the #250 CH-21 durable surface). The row is
// the unknown thread; it lasts until a human decides what it is.
//
// This module is the CRM's read/write vocabulary over that table. The table
// belongs to the Python catering system and carries no RLS policy of its own,
// so the CRM reaches it server-side through the service-role admin client
// (lib/supabase/admin.ts), the same way `POST /api/deals/:id/booked-shifts`
// reads `deals` — never from a browser session. Keep every database call in this
// module on the server; only the pure list helpers at the bottom run in the
// browser.

/** The lifecycle of a candidate row (the CHECK on `status` in migration 031).
 *
 *   new       — captured by the sweep, awaiting a human.
 *   blessed   — a human ran intake: a deal was created and the thread linked.
 *   dismissed — a human marked it not an enquiry; the sweep must not re-flag it.
 *
 * 'blessed' is written by the Bless action, a separate #251 follow-up leaf (it
 * must run the same intake the CH-21 chat op runs, which is not yet built). The
 * CRM queue in this slice writes only 'dismissed'.
 */
export const CANDIDATE_STATUSES = ["new", "blessed", "dismissed"] as const;

export type CandidateStatus = (typeof CANDIDATE_STATUSES)[number];

/** One row of `non_form_candidates`. Mirrors the columns migration 031 defines;
 *  `classifier_verdict` is filled by a later CH-21 slice and is NULL until then. */
export type NonFormCandidate = {
  id: number;
  thread_id: string;
  sender: string | null;
  subject: string | null;
  snippet: string | null;
  message_id: string | null;
  first_seen_at: string;
  classifier_verdict: string | null;
  status: CandidateStatus;
};

const CANDIDATE_COLUMNS =
  "id, thread_id, sender, subject, snippet, message_id, first_seen_at, classifier_verdict, status";

export type LoadCandidatesResult = {
  candidates: NonFormCandidate[];
  error: string | null;
};

/** Every candidate still waiting on a human (`status = 'new'`), oldest first so
 *  the longest-waiting enquiry sits at the top of the queue. A failed read
 *  returns the message and no rows, never a half-list read as empty. */
export async function loadNewCandidates(
  client: SupabaseClient,
): Promise<LoadCandidatesResult> {
  const { data, error } = await client
    .from("non_form_candidates")
    .select(CANDIDATE_COLUMNS)
    .eq("status", "new")
    .order("first_seen_at", { ascending: true });
  if (error) return { candidates: [], error: error.message };
  return { candidates: (data ?? []) as NonFormCandidate[], error: null };
}

export type DismissResult = {
  /** The read/write itself succeeded (false only on a DB error). */
  ok: boolean;
  /** A `new` row actually moved to `dismissed`. False when the row was already
   *  blessed or dismissed, or no longer exists — a no-op, not an error: the
   *  queue only ever shows `new` rows, so the card leaves the view either way. */
  changed: boolean;
  error: string | null;
};

/** Mark one candidate `dismissed`, suppressing a re-flag by the sweep.
 *
 *  Guarded on `status = 'new'`: a row a human already blessed, or that another
 *  session dismissed in a race, is left exactly as it is. Dismiss never
 *  overwrites a bless. */
export async function dismissCandidate(
  client: SupabaseClient,
  id: number,
): Promise<DismissResult> {
  const { data, error } = await client
    .from("non_form_candidates")
    .update({ status: "dismissed" })
    .eq("id", id)
    .eq("status", "new")
    .select("id");
  if (error) return { ok: false, changed: false, error: error.message };
  const changed = Array.isArray(data) && data.length > 0;
  return { ok: true, changed, error: null };
}

/** The queue list with one candidate removed, for the optimistic update after a
 *  Dismiss. Pure, so the client component stays a thin shell over it. */
export function removeCandidate(
  candidates: NonFormCandidate[],
  id: number,
): NonFormCandidate[] {
  return candidates.filter((c) => c.id !== id);
}

/** The queue list with a candidate put back after a failed Dismiss, in queue
 *  order (oldest `first_seen_at` first, as `loadNewCandidates` reads it). Pure,
 *  like `removeCandidate`, so the rollback is decided here and the client
 *  component only applies it. */
export function restoreCandidate(
  candidates: NonFormCandidate[],
  candidate: NonFormCandidate,
): NonFormCandidate[] {
  return [...candidates, candidate].sort((a, b) =>
    a.first_seen_at < b.first_seen_at ? -1 : 1,
  );
}
