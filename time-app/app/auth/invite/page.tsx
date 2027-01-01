import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { invitedId, readInvite } from "@/lib/inviteLink";
import { firstName } from "@/lib/profileName";

export const dynamic = "force-dynamic";

// Where an invite email's link lands. Opening it signs nobody in: that waits for
// the button (POST /api/auth/invite), because mail scanners and link previews
// open links too and would use it up.
export default async function InvitePage({ searchParams }: { searchParams: { t?: string | string[] } }) {
  const token = typeof searchParams.t === "string" ? searchParams.t : "";
  const invite = await readInvite(token);
  if (!invite) {
    // They pressed the button before, and left without choosing a password.
    const { data } = await createClient().auth.getUser();
    redirect(data.user && data.user.id === invitedId(token) ? "/auth/set-password" : "/login?error=link");
  }

  const first = firstName(invite.full_name);
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-100 dark:bg-slate-950 px-4">
      <form
        method="post"
        action="/api/auth/invite"
        className="bg-white dark:bg-slate-900 rounded-lg shadow-xl p-8 w-full max-w-sm space-y-4 border border-slate-200 dark:border-slate-800"
      >
        <input type="hidden" name="t" value={token} />
        <div>
          <h1 className="text-xl font-semibold text-slate-900 dark:text-slate-100">{first ? `Welcome, ${first}` : "Welcome"}</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Withers Time is where you clock in and see your schedule. You&apos;ll sign in with{" "}
            <span className="font-medium">{invite.email}</span>.
          </p>
        </div>
        <button type="submit" className="w-full bg-emerald-500 text-slate-950 rounded-md py-2 font-medium hover:bg-emerald-400">
          Choose my password
        </button>
      </form>
    </div>
  );
}
