import { createClient as createSupabaseClient } from "@supabase/supabase-js";

// Service-role client for trusted SERVER contexts only (route handlers,
// privileged writes that must bypass RLS — e.g. creating time-app shifts from
// a catering stage change). Never import this into a client component.
//
// Falls back to the anon key if the service role key is not set, in which case
// writes will obey RLS and privileged operations will fail closed.
//
// `actor` names who the writes are for, as the X-Bj-Actor header. crm/018's
// deal trace stores it as row_audit.actor_tag (it reads the header only on a
// service-role request), so a deal change a route makes for a signed-in
// person is told apart from an automation's and from raw SQL. A route that
// has checked the sign-in passes crmActor(user.email) (withers-ventures-home
// #875).
export function createAdminClient(actor?: string) {
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
  return createSupabaseClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(actor ? { global: { headers: { "X-Bj-Actor": actor } } } : {}),
  });
}

// The actor tag for a CRM write made for a signed-in person: "crm:<email>".
// The hand-edit job (withers-ventures-home pool/jobs/hand_edits.py) reads any
// crm: tag as a person.
export function crmActor(email: string | null | undefined): string {
  return `crm:${email?.trim() || "unknown"}`;
}
