// Runs staffing records: creates them from a parsed form, runs the automatic
// steps whose time has come, applies the side effects of ticking a step, and
// closes the record when every step is done or skipped. What a step waits for
// is stepWait in ./catalogue.
//
// Every write goes through the service-role client, after the route has
// checked the caller is a manager (or, for the five-minute check, the cron
// secret). The database's owner guard (migration 42) trusts the service role,
// so the owner rule is checked here too: on a record about an owner, only an
// owner may run, tick, untick, stop or reopen (canEditProfile in
// lib/roles.ts), whoever created it. The five-minute check has no actor and
// does not check it. Reads through that client are no-store (see
// lib/supabase/admin.ts), so a record never comes back stale.
//
// No handler here deletes a profile or an auth user. Offboarding bans the
// login and revokes sessions; time_entries cascade from profiles, so a
// delete would take the person's payroll hours with it.
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { INVITE_DAYS } from "@/lib/inviteLink";
import { inviteTeamMember } from "@/lib/team";
import { canEditProfile, OWNER_ONLY_EDIT } from "@/lib/roles";
import { releaseFutureShifts } from "@/lib/inactiveShifts";
import { addMonthsTo } from "@/lib/controlBoard/settings";
import { parseQboEmployeeId } from "@/lib/payroll/qboEmployee";
import { todayInNewYork } from "@/lib/timeOff";
import type {
  Lifecycle,
  LifecycleKind,
  LifecycleStep,
  LifecycleWithSteps,
  Profile,
} from "@/lib/types";
import {
  canSkip,
  endOfWorkday,
  inviteSteps,
  offboardingSteps,
  stepFinished,
  stepWait,
  type InviteForm,
  type OffboardingForm,
  type StepSpec,
} from "./catalogue";

// Once a step has failed this many times, a manager's tries included, the
// five-minute check leaves it for a manager to retry from the Team page.
const MAX_ATTEMPTS = 3;

// A century. Supabase's ban_duration is a Go duration string.
const BAN_FOREVER = "876000h";

export type Actor = { me: Profile; origin: string };

const SYSTEM_ONLY = "Only a manager can run this step from the Team page.";

// Supabase's own link lands only on a redirect URL its Auth settings allow.
const SUPABASE_SENT = " Sent by Supabase; needs the redirect URL allowed in Supabase Auth settings.";

type Outcome = { ok: true; result: string } | { ok: false; result: string };

// Supabase hands back { data, error }; the error is advisory, and every read
// and write on the lifecycle and invite chain must act on it. A swallowed
// read error is the dangerous one: the steps read returning no rows reads as
// "every step is done" and closes an open record (#330). A swallowed write
// error reports a change that never happened. Turn either into a thrown error.
// The staffing routes wrap none of this in a try/catch, so the throw becomes a
// 500 and the request stops without writing anything further; inside an
// automatic step, runReadySteps catches it and fails that step instead.
function orThrow<T>(res: { data: T; error: { message: string } | null }, what: string): T {
  if (res.error) throw new Error(`staffing ${what}: ${res.error.message}`);
  return res.data;
}

// ---------------------------------------------------------------------------
// Load / create
// ---------------------------------------------------------------------------

export async function loadLifecycle(
  admin: SupabaseClient,
  id: number,
): Promise<LifecycleWithSteps | null> {
  const rec = orThrow(
    await admin.from("staff_lifecycle").select("*").eq("id", id).maybeSingle(),
    "load record",
  );
  if (!rec) return null;
  const steps = orThrow(
    await admin
      .from("staff_lifecycle_steps")
      .select("*")
      .eq("lifecycle_id", id)
      .order("seq", { ascending: true }),
    "load steps",
  );
  return { ...(rec as Lifecycle), steps: steps as LifecycleStep[] };
}

export async function listLifecycles(
  client: SupabaseClient,
  opts: { limit?: number } = {},
): Promise<LifecycleWithSteps[]> {
  const recs = orThrow(
    await client
      .from("staff_lifecycle")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(opts.limit ?? 50),
    "list records",
  );
  const rows = recs as Lifecycle[];
  if (!rows.length) return [];
  const steps = orThrow(
    await client
      .from("staff_lifecycle_steps")
      .select("*")
      .in(
        "lifecycle_id",
        rows.map((r) => r.id),
      )
      .order("seq", { ascending: true }),
    "list steps",
  );
  const byId = new Map<number, LifecycleStep[]>();
  for (const s of steps as LifecycleStep[]) {
    const arr = byId.get(s.lifecycle_id) ?? [];
    arr.push(s);
    byId.set(s.lifecycle_id, arr);
  }
  return rows.map((r) => ({ ...r, steps: byId.get(r.id) ?? [] }));
}

export async function createLifecycle(
  admin: SupabaseClient,
  args: {
    kind: LifecycleKind;
    form: InviteForm | OffboardingForm;
    created_by: string;
  },
): Promise<{ id: number } | { error: string }> {
  const specs: StepSpec[] =
    args.kind === "offboarding"
      ? offboardingSteps(args.form as OffboardingForm)
      : inviteSteps(args.form as InviteForm, args.kind);

  const { data: rec, error } = await admin
    .from("staff_lifecycle")
    .insert({
      kind: args.kind,
      employee_id: args.form.employee_id,
      form: args.form,
      created_by: args.created_by,
    })
    .select("id")
    .single();
  if (error || !rec) return { error: error?.message ?? "Could not create the record" };

  const { error: sErr } = await admin.from("staff_lifecycle_steps").insert(
    specs.map((s, i) => ({
      lifecycle_id: rec.id,
      key: s.key,
      seq: i + 1,
      mode: s.mode,
      label: s.label,
      detail: s.detail,
      system: s.system ?? null,
      action: s.action ?? null,
      payload: s.payload ?? {},
    })),
  );
  if (sErr) return { error: sErr.message };
  return { id: rec.id as number };
}

// ---------------------------------------------------------------------------
// Automatic steps
// ---------------------------------------------------------------------------

// `actor` is null when the five-minute check runs the step.
type Ctx = { admin: SupabaseClient; rec: LifecycleWithSteps; actor: Actor | null; now: Date };
type OnPerson = { admin: SupabaseClient; employee_id: string; form: OffboardingForm; now: Date };

/** An offboarding step: it always has a person, because the form names one. */
function offboarding(step: (c: OnPerson) => Promise<Outcome>): (c: Ctx) => Promise<Outcome> {
  return async ({ admin, rec, now }) => {
    if (!rec.employee_id) return { ok: false, result: "No employee on the record" };
    return step({ admin, employee_id: rec.employee_id, form: rec.form as unknown as OffboardingForm, now });
  };
}

const opened = (n: number) => `${n} upcoming shift${n === 1 ? "" : "s"} opened`;

const handlers: Record<string, (c: Ctx) => Promise<Outcome>> = {
  // -- add / re-invite -----------------------------------------------------
  async withers_time_invite({ admin, rec, actor }) {
    if (!actor) return { ok: false, result: SYSTEM_ONLY };
    const f = rec.form as unknown as InviteForm;
    const r = await inviteTeamMember({
      email: f.email,
      full_name: f.legal_name,
      role: f.role,
      phone: f.phone,
      hourly_rate: f.pay_rate,
      pay_type: f.pay_type,
      preferred_name: f.preferred_name,
      start_date: f.start_date,
      me: actor.me,
      origin: actor.origin,
    });
    if (!r.ok) return { ok: false, result: r.error };
    orThrow(
      await admin.from("staff_lifecycle").update({ employee_id: r.user_id }).eq("id", rec.id),
      "save employee id",
    );
    rec.employee_id = r.user_id;
    return {
      ok: true,
      result:
        r.delivery === "starter_password"
          ? `Tell them to sign in at ${actor.origin} with ${r.email} and the starter password, then change it under Account.`
          : `Sign-in link emailed to ${r.email}. It works once, for ${r.delivery === "supabase" ? `about an hour.${SUPABASE_SENT}` : `${INVITE_DAYS} days.`}`,
    };
  },

  async salary_record({ admin, rec, actor, now }) {
    const f = rec.form as unknown as InviteForm;
    if (!actor) return { ok: false, result: SYSTEM_ONLY };
    const from = f.start_date ?? todayInNewYork(now);
    const { error } = await admin.from("profile_salaries").insert({
      profile_id: rec.employee_id,
      annual_salary: f.annual_salary,
      effective_from: from,
      review_by: addMonthsTo(from, 12),
      source: "Add employee form",
      recorded_by: actor.me.id,
    });
    if (error) return { ok: false, result: error.message };
    return { ok: true, result: `In force from ${from}` };
  },

  // -- offboarding -------------------------------------------------------
  shifts_release: offboarding(async ({ admin, employee_id, form, now }) => {
    const { error } = await admin.from("profiles").update({ last_day: form.last_day }).eq("id", employee_id);
    if (error) return { ok: false, result: error.message };
    const after = endOfWorkday(form.last_day);
    const out = await releaseFutureShifts(admin, employee_id, after > now ? after : now);
    if (!out.ok) return { ok: false, result: out.error };
    return { ok: true, result: opened(out.released.length) };
  }),

  // Each part can be repeated, so a failure half way is fixed by running it again.
  sign_in_block: offboarding(async ({ admin, employee_id }) => {
    const ban = await admin.auth.admin.updateUserById(employee_id, { ban_duration: BAN_FOREVER });
    if (ban.error) return { ok: false, result: ban.error.message };
    const sessions = await admin.rpc("revoke_user_sessions", { uid: employee_id });
    if (sessions.error) return { ok: false, result: `revoke_user_sessions: ${sessions.error.message}` };
    const role = await admin.from("profiles").update({ role: "employee" }).eq("id", employee_id);
    if (role.error) return { ok: false, result: role.error.message };
    return { ok: true, result: "Signed out everywhere. Their hours are kept." };
  }),

  mark_inactive: offboarding(async ({ admin, employee_id, now }) => {
    const { error } = await admin.from("profiles").update({ active: false }).eq("id", employee_id);
    if (error) return { ok: false, result: error.message };
    // Someone archived before they were offboarded keeps that date.
    const archive = await admin
      .from("profiles")
      .update({ archived_at: now.toISOString() })
      .eq("id", employee_id)
      .is("archived_at", null);
    if (archive.error) return { ok: false, result: archive.error.message };
    // Anything put on them since the last day was recorded becomes an open
    // shift too (lib/inactiveShifts.ts).
    const out = await releaseFutureShifts(admin, employee_id, now);
    if (!out.ok) return { ok: false, result: `Off the list, but their shifts could not be opened: ${out.error}` };
    const n = out.released.length;
    return { ok: true, result: `Under Show archived.${n ? ` ${opened(n)}.` : ""}` };
  }),
};

// Why `me` may not act on the person this record is about, or null. A
// record with no person yet (an invite before it is sent) has nobody to
// protect; inviteTeamMember checks the email itself.
export async function targetRefusal(
  admin: SupabaseClient,
  employee_id: string | null,
  me: Profile,
): Promise<string | null> {
  if (!employee_id) return null;
  const { data: target, error } = await admin
    .from("profiles")
    .select("role")
    .eq("id", employee_id)
    .maybeSingle();
  if (error) return error.message;
  return canEditProfile(me, target) ? null : OWNER_ONLY_EDIT;
}

async function setStep(
  admin: SupabaseClient,
  step: LifecycleStep,
  patch: Partial<LifecycleStep>,
) {
  orThrow(await admin.from("staff_lifecycle_steps").update(patch).eq("id", step.id), "update step");
}

/**
 * Runs, in order, every unfinished automatic step that waits for nothing (or
 * for a step this run has just finished). A failure leaves the steps that wait
 * for it waiting and does not hold up the others. Returns the messages of the
 * steps that failed.
 */
async function runReadySteps(
  admin: SupabaseClient,
  rec: LifecycleWithSteps,
  actor: Actor | null,
  now: Date,
): Promise<string[]> {
  const refused = actor && (await targetRefusal(admin, rec.employee_id, actor.me));
  const failures: string[] = [];
  for (const step of rec.steps) {
    if (step.mode !== "auto" || stepFinished(step) || stepWait(step, rec.steps, now)) continue;
    if (!actor && step.attempts >= MAX_ATTEMPTS) continue;
    const handler = handlers[step.key];
    let out: Outcome;
    if (refused) {
      out = { ok: false, result: refused };
    } else if (!handler) {
      out = { ok: false, result: `No handler for step ${step.key}` };
    } else {
      try {
        out = await handler({ admin, rec, actor, now });
      } catch (e) {
        out = { ok: false, result: e instanceof Error ? e.message : String(e) };
      }
    }
    const patch: Partial<LifecycleStep> = {
      status: out.ok ? "done" : "failed",
      result: out.result,
      attempts: out.ok ? step.attempts : step.attempts + 1,
      completed_by: out.ok ? (actor?.me.id ?? null) : null,
      completed_at: out.ok ? now.toISOString() : null,
    };
    await setStep(admin, step, patch);
    Object.assign(step, patch);
    if (!out.ok) failures.push(`${step.key}: ${out.result}`);
  }
  return failures;
}

/** Runs what is ready on one record, for the manager who asked. Returns the reloaded record. */
export async function runAutoSteps(id: number, actor: Actor): Promise<LifecycleWithSteps | null> {
  const admin = createAdminClient();
  const rec = await loadLifecycle(admin, id);
  if (!rec || rec.status !== "open") return rec;
  await runReadySteps(admin, rec, actor, new Date());
  await closeIfComplete(admin, id);
  return loadLifecycle(admin, id);
}

/** Lets go of a step held for a manager, then runs what is ready. */
export async function releaseStep(
  id: number,
  key: string,
  actor: Actor,
): Promise<{ rec: LifecycleWithSteps | null; error?: string }> {
  const admin = createAdminClient();
  const rec = await loadLifecycle(admin, id);
  const step = rec?.steps.find((s) => s.key === key);
  if (rec?.status === "open" && step?.payload.hold) {
    const refused = await targetRefusal(admin, rec.employee_id, actor.me);
    if (refused) return { rec, error: refused };
    await setStep(admin, step, { payload: { ...step.payload, hold: false } });
  }
  return { rec: await runAutoSteps(id, actor) };
}

/**
 * The five-minute check's part (app/api/cron/missed-clockins): on every open
 * offboarding, run the steps whose night has come. The owner rule was checked
 * when the record was made or reopened. Each failure is named in `errors`; a
 * step that has failed MAX_ATTEMPTS times waits for a manager's Try again.
 */
export async function runDueOffboardings(now: Date): Promise<{ errors: string[] }> {
  const admin = createAdminClient();
  const open = orThrow(
    await admin.from("staff_lifecycle").select("id").eq("kind", "offboarding").eq("status", "open"),
    "list open offboardings",
  );
  const errors: string[] = [];
  for (const { id } of open as { id: number }[]) {
    try {
      const rec = await loadLifecycle(admin, id);
      if (!rec) continue;
      for (const f of await runReadySteps(admin, rec, null, now)) errors.push(`offboarding #${id} ${f}`);
      await closeIfComplete(admin, id);
    } catch (e) {
      errors.push(`offboarding #${id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { errors };
}

/** Is an offboarding already under way for this person? */
export async function hasOpenOffboarding(admin: SupabaseClient, employee_id: string): Promise<boolean> {
  const rows = orThrow(
    await admin
      .from("staff_lifecycle")
      .select("id")
      .eq("kind", "offboarding")
      .eq("status", "open")
      .eq("employee_id", employee_id)
      .limit(1),
    "find open offboarding",
  );
  return (rows as unknown[]).length > 0;
}

// ---------------------------------------------------------------------------
// Manual steps
// ---------------------------------------------------------------------------

export type ManualInput = {
  note?: string | null;
  skipped?: boolean;
  qbo_employee_id?: string | null;
};

export async function completeManualStep(
  id: number,
  key: string,
  input: ManualInput,
  actor: Actor,
): Promise<{ rec: LifecycleWithSteps | null; error?: string }> {
  const admin = createAdminClient();
  const rec = await loadLifecycle(admin, id);
  if (!rec) return { rec: null, error: "No such record" };
  const step = rec.steps.find((s) => s.key === key);
  if (!step) return { rec, error: "No such step" };
  if (step.mode === "auto") return { rec, error: "That step runs automatically; use Run" };
  const refused = await targetRefusal(admin, rec.employee_id, actor.me);
  if (refused) return { rec, error: refused };
  // Only another step holds up a tick; a manager may do a night step early by hand.
  const wait = stepWait(step, rec.steps, new Date());
  if (wait?.kind === "step") return { rec, error: `Do this first: ${wait.label}.` };
  if (input.skipped && !canSkip(step))
    return { rec, error: "Final pay can't be skipped. If nothing is owed, tick it and say so in the note." };

  let result = (input.note ?? "").trim() || null;

  if (!input.skipped) {
    // Side effects for the steps that carry data back into the app.
    if (key === "qbo_create_employee" && rec.employee_id) {
      const eeid = parseQboEmployeeId(input.qbo_employee_id, "QuickBooks employee id");
      if (!eeid.ok) return { rec, error: eeid.error };
      if (eeid.value) {
        const { error } = await admin
          .from("profiles")
          .update({ qbo_employee_id: eeid.value })
          .eq("id", rec.employee_id);
        if (error) return { rec, error: error.message };
        result = result ? `QuickBooks id ${eeid.value}. ${result}` : `QuickBooks id ${eeid.value}`;
      }
    }
    if (key === "workforce_completed" && rec.employee_id) {
      const { error } = await admin
        .from("profiles")
        .update({ has_workforce: true })
        .eq("id", rec.employee_id);
      if (error) return { rec, error: error.message };
    }
  }

  await setStep(admin, step, {
    status: input.skipped ? "skipped" : "done",
    result,
    completed_by: actor.me.id,
    completed_at: new Date().toISOString(),
  });
  // A tick can be what an automatic step was waiting for.
  return { rec: await runAutoSteps(id, actor) };
}

export async function reopenStep(
  id: number,
  key: string,
  me: Profile,
): Promise<{ rec: LifecycleWithSteps | null; error?: string }> {
  const admin = createAdminClient();
  const rec = await loadLifecycle(admin, id);
  if (!rec) return { rec: null, error: "No such record" };
  const refused = await targetRefusal(admin, rec.employee_id, me);
  if (refused) return { rec, error: refused };
  const step = rec.steps.find((s) => s.key === key);
  if (!step) return { rec, error: "No such step" };
  if (step.mode === "auto") return { rec, error: "Automatic steps are re-run, not reopened" };
  await setStep(admin, step, {
    status: "pending",
    result: null,
    completed_by: null,
    completed_at: null,
    claimed_at: null,
  });
  orThrow(
    await admin
      .from("staff_lifecycle")
      .update({ status: "open", completed_at: null })
      .eq("id", id)
      .eq("status", "done"),
    "reopen record",
  );
  return { rec: await loadLifecycle(admin, id) };
}

export async function setLifecycleStatus(
  id: number,
  status: "open" | "cancelled",
  me: Profile,
): Promise<{ rec: LifecycleWithSteps | null; error?: string }> {
  const admin = createAdminClient();
  const rec = await loadLifecycle(admin, id);
  if (!rec) return { rec: null, error: "No such record" };
  // The five-minute check runs an open offboarding without asking who opened it.
  const refused = await targetRefusal(admin, rec.employee_id, me);
  if (refused) return { rec, error: refused };
  orThrow(
    await admin.from("staff_lifecycle").update({ status, completed_at: null }).eq("id", id),
    "set record status",
  );
  return { rec: await loadLifecycle(admin, id) };
}

async function closeIfComplete(admin: SupabaseClient, id: number) {
  const rec = await loadLifecycle(admin, id);
  if (!rec || rec.status !== "open") return;
  // A record with no steps is never complete. `[].every(...)` is vacuously
  // true, so without this an empty open record — the one a failed steps insert
  // leaves behind — would close itself as done (#330). Only a record that has
  // steps, every one finished, closes.
  if (rec.steps.length === 0) return;
  const allDone = rec.steps.every(stepFinished);
  if (!allDone) return;
  orThrow(
    await admin
      .from("staff_lifecycle")
      .update({ status: "done", completed_at: new Date().toISOString() })
      .eq("id", id),
    "close record",
  );
}
