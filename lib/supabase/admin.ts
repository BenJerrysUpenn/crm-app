import { createClient as createSupabaseClient } from "@supabase/supabase-js";

// Service-role client for trusted SERVER contexts only (route handlers,
// privileged writes that must bypass RLS — e.g. creating time-app shifts from
// a catering stage change). Never import this into a client component.
//
// Falls back to the anon key if the service role key is not set, in which case
// writes will obey RLS and privileged operations will fail closed.
//
// `person` names the signed-in person the writes are made for, sent as the
// X-Bj-Actor header "crm:<email>" ("crm:unknown" when the session carries no
// email). crm/018's deal trace stores it as row_audit.actor_tag (it reads the
// header only on a service-role request), so a deal change a route makes for
// a signed-in person is told apart from an automation's and from raw SQL; the
// hand-edit job (withers-ventures-home pool/jobs/hand_edits.py) reads any
// crm: tag as a person. A route that has checked the sign-in passes
// { signedInAs: user.email } (withers-ventures-home #875).
export function createAdminClient(person?: {
  signedInAs: string | null | undefined;
}) {
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
  return createSupabaseClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(person
      ? {
          global: {
            headers: { "X-Bj-Actor": `crm:${person.signedInAs?.trim() || "unknown"}` },
          },
        }
      : {}),
  });
}
