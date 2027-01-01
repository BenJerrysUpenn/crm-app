// The link in an invite email. It lasts a week.
//
// Supabase's own one-time token lasts about an hour, for every link the project
// issues, too short for a new hire who opens the invite that evening. So the
// email carries a link signed by this app, and the Supabase token is made only
// when the person presses the button on /auth/invite.
//
// Nothing is stored. The signature covers the account's email and its last
// sign-in, so the link stops working once anyone signs in to the account, or if
// its email changes. The link is refused while the person's login is blocked or
// they are archived. Someone only off the schedule (profiles.active false, such
// as office staff) is still on the team, so theirs works.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { isArchived } from "@/lib/teamArchive";

export const INVITE_DAYS = 7;

type Account = Pick<User, "id" | "email" | "last_sign_in_at">;

function signature(account: Account, expires: number): Buffer {
  // Never createAdminClient's fallback, the anon key: that one is public.
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  const lastSignIn = account.last_sign_in_at ? Date.parse(account.last_sign_in_at) : 0;
  return createHmac("sha256", key)
    .update(JSON.stringify(["withers-time-invite", account.id, expires, (account.email ?? "").toLowerCase(), lastSignIn]))
    .digest();
}

export function inviteToken(account: Account): string {
  const expires = Date.now() + INVITE_DAYS * 24 * 3600_000;
  return `${account.id}.${expires}.${signature(account, expires).toString("base64url")}`;
}

/** True when the auth user's login ban (banned_until) is still in the future. */
export function isBanned(user: { banned_until?: string | null } | undefined): boolean {
  const until = user?.banned_until;
  return !!until && new Date(until).getTime() > Date.now();
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** The sign-in page's notice: this link is finished, or try it again shortly. */
type Refusal = "link" | "retry";

type Invited = { email: string; full_name: string | null };

/**
 * The person a link is for, or, when it is refused, the path to send the browser to.
 *
 * Pressing the button uses the link up, so the person it signed in (`supabase` is
 * the browser's session) goes on to choose their password: a second tap, or the
 * email opened again. Anyone else is told it no longer works. The id is read off an
 * unchecked token, which only ever picks between two pages.
 */
export async function readInvite(token: string, supabase: SupabaseClient): Promise<Invited | { refused: string }> {
  const invite = await checkInvite(token);
  if (!("refused" in invite)) return invite;
  if (invite.refused === "retry") return { refused: "/login?error=retry" };
  const { data } = await supabase.auth.getUser();
  return { refused: data.user && data.user.id === token.split(".")[0] ? "/auth/set-password" : "/login?error=link" };
}

async function checkInvite(token: string): Promise<Invited | { refused: Refusal }> {
  const dead = { refused: "link" } as const;
  const [id, expiresText, sig, ...rest] = token.split(".");
  const expires = Number(expiresText);
  if (!UUID.test(id) || !sig || rest.length || !(expires > Date.now())) return dead;

  const admin = createAdminClient();
  const { data, error } = await admin.auth.admin.getUserById(id);
  if (error && error.status !== 404) return lookupFailed(error.message);
  const user = data?.user;
  if (!user?.email) return dead;

  const given = Buffer.from(sig, "base64url");
  const right = signature(user, expires);
  if (given.length !== right.length || !timingSafeEqual(given, right)) return dead;

  if (isBanned(user as { banned_until?: string | null })) return dead;
  const { data: profile, error: profileError } = await admin.from("profiles").select("full_name, archived_at").eq("id", id).maybeSingle();
  if (profileError) return lookupFailed(profileError.message);
  if (!profile || isArchived(profile)) return dead;
  return { email: user.email, full_name: profile.full_name };
}

// The link may be good, so it is not called expired.
function lookupFailed(why: string): { refused: Refusal } {
  console.error("invite link: could not be checked", why);
  return { refused: "retry" };
}
