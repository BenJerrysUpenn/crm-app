import { createClient } from "@/lib/supabase/server";
import { createAdminClient, crmActor } from "@/lib/supabase/admin";
import { redirect } from "next/navigation";
import TopBar from "@/components/TopBar";
import EnquiryQueue from "@/components/EnquiryQueue";
import { loadNewCandidates } from "@/lib/nonFormCandidates";

export const dynamic = "force-dynamic";

// /enquiries — the non-form enquiry queue (withers-ventures-home #251 CH-22).
//
// Lists every `non_form_candidates` row still at `status = 'new'`: the
// new-thread catering emails the sweep flagged but could not match to a deal
// (Catering-Manager migration 031, the #250 CH-21 durable surface). Managers
// and owners reach it; the middleware role gate bounces everyone else, as on
// every CRM path. The table carries no RLS policy, so it is read with the
// service-role admin client, server-side only.
export default async function EnquiriesPage() {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login");
  }

  const { candidates, error } = await loadNewCandidates(createAdminClient(crmActor(user.email)));

  return (
    <div className="min-h-screen flex flex-col">
      <TopBar email={user.email ?? ""} />
      <main className="flex-1 overflow-auto">
        {error ? (
          <div className="p-8 text-red-600">
            Could not load enquiries: {error}
          </div>
        ) : (
          <EnquiryQueue initialCandidates={candidates} />
        )}
      </main>
    </div>
  );
}
