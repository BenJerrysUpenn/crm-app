import { createClient } from "@/lib/supabase/server";
import { getProfile } from "@/lib/auth";
import { financeAccess } from "@/lib/financeAccess";
import { isOwnerRole } from "@/lib/roles";
import { isPaymentId, type UtilityPayment } from "@/lib/utilityPayment";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

/** Postgres: raise_exception, what migration 66 raises when it is too late to arrive on time. */
const RAISED = "P0001";

// POST /api/payroll/utilities/:id/approve
//
// An owner approves one water and electric payment: this payee, this amount,
// this date (migration 66 freezes them). Called by the page the email's link
// opens, never by the link itself, so an email scanner that fetches the link
// approves nothing. A repeat answers with the payment as it is.
export async function POST(_request: Request, { params }: { params: { id: string } }) {
  const me = await getProfile();
  if (!me || financeAccess(me) !== "allowed")
    return NextResponse.json({ error: "Managers only" }, { status: 403 });
  if (!isOwnerRole(me.role)) return NextResponse.json({ error: "Only an owner can approve a payment." }, { status: 403 });
  if (!isPaymentId(params.id)) return NextResponse.json({ error: "There is no such payment." }, { status: 404 });

  const { data, error } = await createClient().rpc("approve_utility_payment", { p_id: params.id });
  if (error) return NextResponse.json({ error: error.message }, { status: error.code === RAISED ? 409 : 500 });
  const payment = (data as UtilityPayment[] | null)?.[0];
  if (!payment) return NextResponse.json({ error: "There is no such payment." }, { status: 404 });
  return NextResponse.json({ payment });
}
