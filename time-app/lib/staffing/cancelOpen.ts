// Someone is either joining or leaving, so starting one stops the other's
// checklist. Its own module because lib/team.ts and the staffing route both
// need it, and team cannot import lib/staffing/execute.ts, which imports team.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { LifecycleKind } from "@/lib/types";

/** Cancels this person's open checklists of these kinds. Returns why it could not, or null. */
export async function cancelOpenChecklists(
  admin: SupabaseClient,
  employee_id: string,
  kinds: LifecycleKind[],
): Promise<string | null> {
  const { error } = await admin
    .from("staff_lifecycle")
    .update({ status: "cancelled" })
    .eq("employee_id", employee_id)
    .in("kind", kinds)
    .eq("status", "open");
  return error?.message ?? null;
}
