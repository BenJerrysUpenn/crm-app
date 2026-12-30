import type { SupabaseClient } from "@supabase/supabase-js";
import { isTerminal, type Stage } from "@/lib/stages";
import { PAYMENT_STATUSES, type PaymentStatus } from "@/lib/menuOptions";
import type { Deal } from "@/lib/types";

export type StagePatch = {
  stage: Stage;
  is_active: number;
  updated_at: string;
};

type DealEventRow = {
  deal_id: number;
  field: string;
  old_value: string | null;
  new_value: string;
  at: string;
  actor: string;
  source: string;
};

// What writeStageChange and writePaymentStatus return.
export type StageChangeResult = {
  /** The write did not happen. */
  error: { message: string } | null;
  /** The write happened and its history did not. Show this to the person. */
  historyError: string | null;
};

// Build the exact patch the database expects for a stage change.
// Used by the Kanban drag handler, the calendar, the detail-drawer dropdown,
// and the call desk's "close deal as lost".
//
// `deals.boomerang_reason` is deliberately absent. The automatic boomerang
// follow-up was retired by bj-finance #333 (executed in Catering-Manager
// #339/#340), and migration 018b drops the column outright — writing it here
// would make every stage change fail with "column boomerang_reason does not
// exist". See bj-finance #466.
//
// `payment_status` is deliberately absent too. A stage move says nothing about
// money: a person records payment with the card's deposit/paid pill or the
// drawer. Stamping Deposit Paid on a move to Booked Paid put a deposit on a deal
// nobody had paid when it was moved back by hand (bj-finance #750).
export function buildStagePatch(newStage: Stage): StagePatch {
  return {
    stage: newStage,
    is_active: isTerminal(newStage) ? 0 : 1,
    updated_at: new Date().toISOString(),
  };
}

// The one way the CRM moves a deal between stages. Writes the move and its
// deal_events rows, the same rows Catering-Manager's db.update_deal writes.
//
// The old value is read from the row, because what a screen holds can be stale:
// the catering sweep moves deals too. The update only lands if the stage is
// still the one read, so the history cannot name the wrong starting point.
//
// The two writes are not atomic: PostgREST runs each in its own transaction. If
// the history insert fails the move stands, and historyError says so.
export async function writeStageChange(
  supabase: SupabaseClient,
  dealId: number,
  patch: StagePatch,
): Promise<StageChangeResult> {
  const { data: before, error: readError } = await supabase
    .from("deals")
    .select("stage, is_active")
    .eq("id", dealId)
    .maybeSingle();
  if (readError) return failed(readError);
  if (!before) return failed({ message: `Deal ${dealId} was not found.` });
  // Already in that stage: nothing to write, and nothing went wrong.
  if (before.stage === patch.stage) return { error: null, historyError: null };

  const { data: moved, error: moveError } = await supabase
    .from("deals")
    .update(patch)
    .eq("id", dealId)
    .eq("stage", before.stage)
    .select("id");
  if (moveError) return failed(moveError);
  // RLS and a lost race both answer with no rows and no error.
  if (!moved?.length)
    return failed({
      message: `Deal ${dealId} was not moved: it changed while this was saving, or this login may not change it. Refresh and try again.`,
    });

  const rows = stageEventRows(dealId, before, patch);
  return logDealEvents(supabase, rows, `Deal ${dealId} moved to ${patch.stage}`);
}

// The deal_events rows for a move from `before` to `patch`: always the stage,
// and is_active when the move changes it, both as text.
function stageEventRows(
  dealId: number,
  before: { stage: string; is_active: number | null },
  patch: StagePatch,
): EventChange[] {
  const rows: EventChange[] = [
    { deal_id: dealId, field: "stage", old_value: before.stage, new_value: patch.stage },
  ];
  if (before.is_active !== patch.is_active) {
    rows.push({
      deal_id: dealId,
      field: "is_active",
      old_value: before.is_active === null ? null : String(before.is_active),
      new_value: String(patch.is_active),
    });
  }
  return rows;
}

// The one way the CRM records a payment status: the card's Deposit/Paid pill,
// the drawer's Payment status, and the Event Complete ask's "Paid in full".
// Writes payment_status and a deal_events row for it, in the shape stage moves
// use, so the history says who marked a deal paid (withers-ventures-home #866).
//
// Same rules as writeStageChange: the old value is read from the row, the
// update only lands if the status is still that one (the catering sweep writes
// it too), and a status the deal already has writes nothing. The two writes are
// not atomic; if the history insert fails the status stands and historyError
// says so.
export async function writePaymentStatus(
  supabase: SupabaseClient,
  dealId: number,
  next: PaymentStatus,
): Promise<StageChangeResult> {
  if (!(PAYMENT_STATUSES as readonly string[]).includes(next))
    return failed({ message: `${next} is not a payment status.` });
  const { data: before, error: readError } = await supabase
    .from("deals")
    .select("payment_status")
    .eq("id", dealId)
    .maybeSingle();
  if (readError) return failed(readError);
  if (!before) return failed({ message: `Deal ${dealId} was not found.` });
  const old: string | null = before.payment_status ?? null;
  if (old === next) return { error: null, historyError: null };

  const write = supabase
    .from("deals")
    .update({ payment_status: next, updated_at: new Date().toISOString() })
    .eq("id", dealId);
  // SQL's `= NULL` is never true: a deal with no status yet is matched with is().
  const guarded = old === null ? write.is("payment_status", null) : write.eq("payment_status", old);
  const { data: written, error: writeError } = await guarded.select("id");
  if (writeError) return failed(writeError);
  if (!written?.length)
    return failed({
      message: `Deal ${dealId}'s payment was not saved: it changed while this was saving, or this login may not change it. Refresh and try again.`,
    });

  return logDealEvents(
    supabase,
    [{ deal_id: dealId, field: "payment_status", old_value: old, new_value: next }],
    `Deal ${dealId}'s payment was saved as ${next}`,
  );
}

export type SavedEdits = {
  /** The deal as the view should now show it; null when nothing was saved. */
  deal: Deal | null;
  /** The edits still unsaved. */
  edits: Partial<Deal>;
  /** What to tell the person, or null when there is nothing to say. */
  message: string | null;
};

// Save the drawer's edits. Payment status is written on its own, first, through
// writePaymentStatus, so deal_events says who changed it (withers-ventures-home
// #866); if it fails nothing else is saved. Every other edited field follows in
// one update, with cart_service kept in step with the extras. If that update
// fails after the payment landed, only the other fields stay unsaved.
export async function saveDealEdits(
  supabase: SupabaseClient,
  deal: Deal,
  edits: Partial<Deal>,
): Promise<SavedEdits> {
  const { payment_status, ...rest } = edits;
  const payment = payment_status as PaymentStatus | undefined;
  let historyNote: string | null = null;
  if (payment !== undefined) {
    const res = await writePaymentStatus(supabase, deal.id, payment);
    if (res.error) return { deal: null, edits, message: res.error.message };
    if (res.historyError) {
      historyNote = `Payment status saved, but its history was not saved: ${res.historyError}`;
    }
    if (Object.keys(rest).length === 0) {
      return {
        deal: { ...deal, payment_status: payment, updated_at: new Date().toISOString() } as Deal,
        edits: {},
        message: historyNote,
      };
    }
  }
  const updates: Record<string, unknown> = {
    ...rest,
    updated_at: new Date().toISOString(),
  };
  // Keep cart_service column in sync with whether "Ice Cream Cart"
  // is present in the extras list. They're stored separately but
  // semantically the same signal; without this sync the staff math
  // keeps forcing min 2 staff on a deal where the cart was removed.
  if ("extras" in edits) {
    const hasCart = /ice\s*cream\s*cart/i.test(edits.extras ?? "");
    updates.cart_service = hasCart ? 1 : 0;
  }
  const { error } = await supabase
    .from("deals")
    .update(updates)
    .eq("id", deal.id);
  if (error) {
    if (payment !== undefined) {
      // The payment status landed; only the other fields are still unsaved.
      return {
        deal: { ...deal, payment_status: payment } as Deal,
        edits: rest,
        message: `Payment status saved. The other changes were not: ${error.message}`,
      };
    }
    return { deal: null, edits, message: error.message };
  }
  return {
    deal: { ...deal, ...edits, updated_at: String(updates.updated_at) } as Deal,
    edits: {},
    message: historyNote,
  };
}

type EventChange = Omit<DealEventRow, "at" | "actor" | "source">;

// Append deal_events rows under the signed-in person, as Catering-Manager's
// db.update_deal does: actor `crm:<email>`, source `crm-app`.
async function logDealEvents(
  supabase: SupabaseClient,
  changes: EventChange[],
  what: string,
): Promise<StageChangeResult> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const by = {
    // db.now_iso(): UTC, second precision, no suffix.
    at: new Date().toISOString().slice(0, 19),
    actor: `crm:${user?.email ?? "unknown"}`,
    source: "crm-app",
  };
  const rows: DealEventRow[] = changes.map((c) => ({ ...c, ...by }));
  const { error: historyError } = await supabase.from("deal_events").insert(rows);
  if (historyError) {
    console.error(`${what}, but deal_events was not written: ${historyError.message}`);
    return { error: null, historyError: historyError.message };
  }
  return { error: null, historyError: null };
}

function failed(error: { message: string }): StageChangeResult {
  return { error, historyError: null };
}
