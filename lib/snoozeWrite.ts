import type { SupabaseClient } from "@supabase/supabase-js";

// Snooze and Wake from the board (withers-ventures-home #777, #783). Both call
// Catering-Manager's snooze_deal and wake_deal (migrations 032, 033) as RPCs: the
// database checks the rules (Open or Sent Quote only, wake date after today in Eastern) and
// writes the deal_events row in the same transaction, so the app never writes
// the snooze columns itself.

export type SnoozeResult = {
  snoozed_until: string | null;
  snoozed_at: string | null;
  error: string | null;
};

type Row = { snoozed_until: string | null; snoozed_at: string | null };

function read(
  data: unknown,
  error: { message: string } | null,
): SnoozeResult {
  if (error) return { snoozed_until: null, snoozed_at: null, error: error.message };
  const row = (Array.isArray(data) ? data[0] : data) as Row | undefined;
  if (!row) return { snoozed_until: null, snoozed_at: null, error: "Deal not found" };
  return { snoozed_until: row.snoozed_until, snoozed_at: row.snoozed_at, error: null };
}

/** Snooze an Open or Sent Quote deal until `wakeYmd` (an Eastern YYYY-MM-DD after today). */
export async function snoozeDeal(
  supabase: SupabaseClient,
  dealId: number,
  wakeYmd: string,
): Promise<SnoozeResult> {
  const { data, error } = await supabase.rpc("snooze_deal", {
    p_deal_id: dealId,
    p_wake_date: wakeYmd,
  });
  return read(data, error);
}

/** Wake a snoozed deal now. Waking an awake deal changes nothing. */
export async function wakeDeal(
  supabase: SupabaseClient,
  dealId: number,
): Promise<SnoozeResult> {
  const { data, error } = await supabase.rpc("wake_deal", { p_deal_id: dealId });
  return read(data, error);
}
