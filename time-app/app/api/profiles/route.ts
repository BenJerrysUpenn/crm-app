import { getProfile } from "@/lib/auth";
import { siteOrigin } from "@/lib/authLinks";
import { inviteTeamMember } from "@/lib/team";
import { NextResponse } from "next/server";
import { isManager } from "@/lib/roles";

// POST /api/profiles
//
// Manager-only. Creates a new team member from their email address. With
// STARTER_PASSWORD set, a new person's account starts with that password and no
// email goes out. Otherwise, and for an existing account, they are emailed a
// sign-in link: by the app via Resend, landing on /auth/confirm, or by Supabase
// when RESEND_API_KEY is unset. The `handle_new_user` trigger on auth.users
// creates the profiles row.
//
// Body:
//   { email: string, full_name: string, role?: 'employee'|'manager'|'owner',
//     phone?: string, hourly_rate?: number }
//
// If the auth user already exists (someone re-invited), we still upsert
// their profile fields so the manager's input isn't lost.
//
// The work itself lives in lib/team.ts (inviteTeamMember) so the Team page's
// Add employee and Re-invite steps (lib/staffing/execute.ts) run the
// identical path, owner checks included: only an owner may make someone an
// owner or re-invite an owner's email (lib/roles.ts).
//
// Per Alina 2026-08-27: "Add a way to add new employees on the team page."
export async function POST(request: Request) {
  const me = await getProfile();
  if (!me || !isManager(me))
    return NextResponse.json({ error: "Managers only" }, { status: 403 });

  let body: {
    email?: string;
    full_name?: string;
    role?: string;
    phone?: string;
    hourly_rate?: number;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Bad JSON" }, { status: 400 });
  }

  const r = await inviteTeamMember({
    email: body.email ?? "",
    full_name: body.full_name ?? "",
    role: body.role,
    phone: body.phone,
    hourly_rate: body.hourly_rate,
    me,
    origin: siteOrigin(request),
  });
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });

  return NextResponse.json({
    ok: true,
    user_id: r.user_id,
    email: r.email,
    delivery: r.delivery,
  });
}
