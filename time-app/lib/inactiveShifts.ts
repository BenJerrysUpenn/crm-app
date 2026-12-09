// What happens to a person's shifts when they stop being on the schedule
// (profiles.active = false), and how every reader treats a shift that is still
// assigned to someone who is not (crm-app #331 / withers-ventures-home #331).
//
// The rule, chosen over "refuse until reassigned": setting someone inactive
// turns every one of their FUTURE shifts into an open shift (employee_id null)
// and tells the manager which ones. Open shifts are the schedule's own "needs
// someone" signal: the grid has an Open shifts row, auto-fill picks them up,
// and the coverage check already counts a shift with no employee as covering
// nothing. Refusing instead would make a manager reassign shift by shift
// before recording a fact (she left, she was archived) that is already true.
//
// Three paths set active = false and all of them call releaseFutureShifts:
// the Team page's On schedule box and Archive (PATCH /api/profiles/:id), and
// the offboarding step mark_inactive (lib/staffing/execute.ts).
//
// The safety net for shifts that sit on an inactive person anyway (set
// inactive by SQL, or a release that failed): the grid always shows a row
// for them that week (inactiveOwnersOfShifts), and the reminder and coverage
// readers treat their shifts as open (inactiveIdsAmong).
//
// Past shifts are left alone: they are history and the payroll and labor
// reads need to know who worked them.

import type { SupabaseClient } from "@supabase/supabase-js";
import { fmtDate } from "./format.ts";

export type ReleasedShift = {
  id: number;
  starts_at: string;
  ends_at: string;
  position: string | null;
};

export type ReleaseResult =
  | { ok: true; released: ReleasedShift[] }
  | { ok: false; error: string };

/**
 * Turns the person's shifts that have not finished yet (ends_at after `now`)
 * into open shifts. Reads them first so the manager can be told which ones;
 * the update names the same ids and still requires the shift to be theirs, so
 * a shift reassigned in between is not taken from its new owner, and only the
 * shifts the update actually opened are reported.
 */
export async function releaseFutureShifts(
  supabase: SupabaseClient,
  employeeId: string,
  now: Date = new Date(),
): Promise<ReleaseResult> {
  const read = await supabase
    .from("shifts")
    .select("id, starts_at, ends_at, position")
    .eq("employee_id", employeeId)
    .gt("ends_at", now.toISOString())
    .order("starts_at", { ascending: true });
  if (read.error) return { ok: false, error: read.error.message };
  const shifts = (read.data ?? []) as ReleasedShift[];
  if (shifts.length === 0) return { ok: true, released: [] };

  const write = await supabase
    .from("shifts")
    .update({ employee_id: null })
    .in("id", shifts.map((s) => s.id))
    .eq("employee_id", employeeId)
    .select("id, starts_at, ends_at, position");
  if (write.error) return { ok: false, error: write.error.message };
  const opened = new Set(((write.data ?? []) as { id: number }[]).map((r) => r.id));
  return { ok: true, released: shifts.filter((s) => opened.has(s.id)) };
}

/** The line the Team page shows after the change: how many shifts are open now, and which days. */
export function releasedNotice(released: ReleasedShift[]): string | null {
  if (released.length === 0) return null;
  const days = Array.from(new Set(released.map((s) => fmtDate(s.starts_at))));
  const n = released.length;
  return `${n} upcoming shift${n === 1 ? " is" : "s are"} now open on the schedule (${days.join(", ")}). Assign them from the Schedule page.`;
}

/** Shown when the person was saved as inactive but their shifts could not be opened. */
export function releaseFailedNotice(error: string): string {
  return `Saved, but their upcoming shifts could not be opened (${error}). They still show on the Schedule, flagged inactive: reassign them there.`;
}

/**
 * The people on `shifts` who are not in `activeIds`, in first-seen order: the
 * schedule grid gives each of them a row for the week so no shift can vanish.
 */
export function inactiveOwnersOfShifts(
  shifts: { employee_id: string | null }[],
  activeIds: Iterable<string>,
): string[] {
  const active = new Set(activeIds);
  const seen: string[] = [];
  for (const s of shifts) {
    if (s.employee_id && !active.has(s.employee_id) && !seen.includes(s.employee_id)) seen.push(s.employee_id);
  }
  return seen;
}

/**
 * Of the given people, the ids whose profile says active = false. Null when the
 * read failed, so a caller decides what a bad read means for it (the coverage
 * check reports unavailable; a reminder sends as though nobody were inactive).
 */
export async function inactiveIdsAmong(
  supabase: SupabaseClient,
  employeeIds: (string | null)[],
): Promise<Set<string> | null> {
  const ids = Array.from(new Set(employeeIds.filter((id): id is string => !!id)));
  if (ids.length === 0) return new Set();
  const { data, error } = await supabase.from("profiles").select("id, active").in("id", ids);
  if (error) return null;
  return new Set(((data ?? []) as { id: string; active: boolean }[]).filter((p) => p.active === false).map((p) => p.id));
}

/** A shift as the coverage check should count it: an inactive person's shift covers nothing, like an open one. */
export function openIfInactive<T extends { employee_id: string | null }>(shifts: T[], inactive: Set<string>): T[] {
  return shifts.map((s) => (s.employee_id && inactive.has(s.employee_id) ? { ...s, employee_id: null } : s));
}
