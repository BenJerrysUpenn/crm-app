import { NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getProfile } from "@/lib/auth";
import { siteOrigin } from "@/lib/authLinks";
import { parseInvite, parseOffboarding, parseUuid } from "@/lib/staffing/forms";
import { createLifecycle, hasOpenOffboarding, runAutoSteps, targetRefusal } from "@/lib/staffing/execute";
import { cancelOpenChecklists } from "@/lib/staffing/cancelOpen";
import { DATED_TABLES } from "@/lib/controlBoard/save";
import { canAssignRole, isManager, isOwner, OWNER_ONLY_EDIT } from "@/lib/roles";
import type { LifecycleKind, Role } from "@/lib/types";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

// POST /api/staffing
// Manager-only (owners included). Body: { kind: 'onboarding'|'reinvite'|'offboarding', ...form }
//   onboarding:  legal_name, email, preferred_name?, phone?, role?, start_date?,
//                pay_type?, pay_rate?, annual_salary? (owners only),
//                systems?: ['square','slack','qbo','google']
//   reinvite:    employee_id + the same fields (email defaults to the login email)
//   offboarding: employee_id, last_day, reason, reason_note?,
//                block_when?: 'last_day'|'now'|'hold', systems?
// Creates the record and its steps, then runs the automatic steps that are
// ready. The rest wait for their night or for a tick (stepWait in
// lib/staffing/catalogue.ts).
//
// Owner rule (lib/roles.ts), checked before any record is created: only an
// owner may re-invite or offboard an owner, give the owner role, or set a salary.
export async function POST(request: Request) {
  const me = await getProfile();
  if (!me || !isManager(me))
    return NextResponse.json({ error: "Managers only" }, { status: 403 });

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Bad JSON" }, { status: 400 });
  }
  const kind = body.kind as LifecycleKind;
  const admin = createAdminClient();
  const actor = { me, origin: siteOrigin(request) };

  let created: { id: number } | { error: string };

  if (kind === "onboarding" || kind === "reinvite") {
    let existing: { id: string; email: string | null } | null = null;
    if (kind === "reinvite") {
      const id = parseUuid(body, "employee_id");
      if (!id) return NextResponse.json({ error: "Pick the person" }, { status: 400 });
      const { data: u } = await admin.auth.admin.getUserById(id);
      if (!u.user) return NextResponse.json({ error: "No such team member" }, { status: 400 });
      const refusal = await targetRefusal(admin, id, me);
      if (refusal) return NextResponse.json({ error: refusal }, { status: 403 });
      existing = { id, email: u.user.email ?? null };
    }
    const p = parseInvite(body, existing);
    if (!p.ok) return NextResponse.json({ error: p.error }, { status: 400 });
    if (!canAssignRole(me, p.form.role))
      return NextResponse.json({ error: OWNER_ONLY_EDIT }, { status: 403 });
    if (p.form.annual_salary !== null && !isOwner(me))
      return NextResponse.json({ error: DATED_TABLES.profile_salaries.ownersOnly }, { status: 403 });
    created = await createLifecycle(admin, {
      kind,
      form: p.form,
      created_by: me.id,
    });
  } else if (kind === "offboarding") {
    const employee_id = parseUuid(body, "employee_id");
    let lookup: { name: string; email: string | null; role: Role } | null = null;
    if (employee_id) {
      const refusal = await targetRefusal(admin, employee_id, me);
      if (refusal) return NextResponse.json({ error: refusal }, { status: 403 });
      const { data: prof } = await admin
        .from("profiles")
        .select("full_name, role")
        .eq("id", employee_id)
        .maybeSingle();
      if (prof) {
        const { data: u } = await admin.auth.admin.getUserById(employee_id);
        lookup = {
          name: (prof.full_name as string | null) ?? u.user?.email ?? employee_id,
          email: u.user?.email ?? null,
          role: prof.role as Role,
        };
      }
    }
    const p = parseOffboarding(body, lookup);
    if (!p.ok) return NextResponse.json({ error: p.error }, { status: 400 });
    if (p.form.employee_id === me.id)
      return NextResponse.json({ error: "You cannot offboard yourself" }, { status: 400 });
    if (await hasOpenOffboarding(admin, p.form.employee_id))
      return NextResponse.json({ error: "They are already being offboarded. Open it from In progress." }, { status: 409 });
    // Leaving before their setup was finished: that checklist has nothing left to do.
    const stopErr = await cancelOpenChecklists(admin, p.form.employee_id, ["onboarding", "reinvite"]);
    if (stopErr)
      return NextResponse.json({ error: `Their setup checklist could not be stopped: ${stopErr}` }, { status: 500 });
    created = await createLifecycle(admin, {
      kind,
      form: p.form,
      created_by: me.id,
    });
  } else {
    return NextResponse.json({ error: "Unknown form kind" }, { status: 400 });
  }

  if ("error" in created)
    return NextResponse.json({ error: created.error }, { status: 400 });

  return NextResponse.json({ ok: true, record: await runAutoSteps(created.id, actor) });
}
