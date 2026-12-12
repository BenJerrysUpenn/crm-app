import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient, crmActor } from "@/lib/supabase/admin";
import { dismissCandidate } from "@/lib/nonFormCandidates";

export const dynamic = "force-dynamic";

// POST /api/enquiries/:id/dismiss
//
// Marks a non-form enquiry candidate `dismissed` (withers-ventures-home #251
// CH-22), so the catering sweep stops re-flagging that thread. The row lives in
// `non_form_candidates`, a Catering-Manager-owned table with no RLS policy, so
// the write goes through the service-role admin client — reached only after the
// CRM sign-in check below, and gated to managers/owners by the middleware role
// gate on every path (lib/supabase/middleware.ts).
//
// Idempotent and safe: the status write is guarded on `status = 'new'`
// (lib/nonFormCandidates.ts), so it never overwrites a row a human already
// blessed, and a second dismiss is a no-op. Dismiss persists to the database —
// nothing about the queue lives in the browser.
export async function POST(
  _request: Request,
  { params }: { params: { id: string } },
) {
  // Require an authenticated CRM session before touching the admin client.
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user)
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });

  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0)
    return NextResponse.json({ error: "Bad candidate id" }, { status: 400 });

  const admin = createAdminClient(crmActor(user.email));
  const result = await dismissCandidate(admin, id);
  if (!result.ok)
    return NextResponse.json({ error: result.error }, { status: 500 });

  return NextResponse.json({ ok: true, id, changed: result.changed });
}
