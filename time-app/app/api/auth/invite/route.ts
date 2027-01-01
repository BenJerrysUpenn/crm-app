import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { oneTimeToken } from "@/lib/authLinks";
import { readInvite, refusedInvitePath } from "@/lib/inviteLink";

// POST /api/auth/invite  (form: t)
// The button on /auth/invite. Public: the signed link is the proof. Signs the
// person in and sends them to choose a password.
export async function POST(request: Request) {
  // 303: the browser follows with a GET.
  const go = (path: string) => NextResponse.redirect(new URL(path, request.url), 303);
  const form = await request.formData().catch(() => null);
  const token = String(form?.get("t") ?? "");
  const supabase = createClient();

  const invite = await readInvite(token);
  if ("refused" in invite) return go(await refusedInvitePath(token, invite.refused, supabase));

  const made = await oneTimeToken(invite.email);
  if ("error" in made) {
    console.error("invite sign-in: no token", made.error);
    return go("/login?error=retry");
  }
  const { error } = await supabase.auth.verifyOtp({ type: made.type, token_hash: made.token_hash });
  if (error) {
    console.error("invite sign-in: token refused", error.message);
    return go("/login?error=retry");
  }
  return go("/auth/set-password");
}
