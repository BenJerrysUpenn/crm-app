// The coi_requests reads and writes the COI popup makes (withers-ventures-home
// #795, supabase/crm/015_coi_requests.sql), against the signed-in browser
// client, so row security decides who may. The popup only ever:
//   - reads a deal's newest request,
//   - inserts a `pending` request (the Dell worker takes it from there),
//   - cancels a pending or waiting request.
// Everything else on the row is the Dell worker's, which connects as the
// database owner.
//
// Until 015 is applied the table is missing; every call then answers
// "not_set_up" so the popup can still show the form and Mark COI sent.

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  CANCELLABLE_COI_STATUSES,
  type CoiAnswers,
  type CoiRequestRow,
} from "@/lib/coi";

type PgError = { code?: string; message: string } | null;

export type CoiLoad =
  | { state: "ready"; latest: CoiRequestRow | null }
  | { state: "not_set_up" }
  | { state: "error"; message: string };

export type CoiWrite =
  | { state: "done" }
  | { state: "not_set_up" }
  | { state: "error"; message: string };

/** The table of migration 015 is missing (Postgres 42P01, or PostgREST's
 *  PGRST205 "not in the schema cache"). */
export function isCoiTableMissing(error: PgError): boolean {
  return error !== null && ["42P01", "PGRST205"].includes(error.code ?? "");
}

/** The deal's newest request, or null when it has none. */
export async function loadLatestCoiRequest(
  client: SupabaseClient,
  dealId: number,
): Promise<CoiLoad> {
  const { data, error } = await client
    .from("coi_requests")
    .select("*")
    .eq("deal_id", dealId)
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (isCoiTableMissing(error)) return { state: "not_set_up" };
  if (error) return { state: "error", message: error.message };
  return { state: "ready", latest: (data as CoiRequestRow | null) ?? null };
}

/** Insert a `pending` request. The database stamps requested_by with the
 *  signed-in email and refuses a second open request for the same deal. */
export async function requestCoi(
  client: SupabaseClient,
  dealId: number,
  answers: CoiAnswers,
): Promise<CoiWrite> {
  const { error } = await client
    .from("coi_requests")
    .insert({ deal_id: dealId, status: "pending", answers });
  if (isCoiTableMissing(error)) return { state: "not_set_up" };
  if (error?.code === "23505") {
    return {
      state: "error",
      message: "This deal already has a request in progress. Cancel it first to send a new one.",
    };
  }
  if (error) return { state: "error", message: error.message };
  return { state: "done" };
}

/** Cancel a request that is still pending or waiting for the certificate. A
 *  request that has moved on in the meantime is left alone and reported. */
export async function cancelCoiRequest(
  client: SupabaseClient,
  requestId: number,
  now: string,
): Promise<CoiWrite> {
  const { data, error } = await client
    .from("coi_requests")
    .update({ status: "cancelled", updated_at: now })
    .eq("id", requestId)
    .in("status", [...CANCELLABLE_COI_STATUSES])
    .select("id");
  if (isCoiTableMissing(error)) return { state: "not_set_up" };
  if (error) return { state: "error", message: error.message };
  if (!Array.isArray(data) || data.length === 0) {
    return {
      state: "error",
      message: "The request moved on before it could be cancelled. Its progress is shown below.",
    };
  }
  return { state: "done" };
}
