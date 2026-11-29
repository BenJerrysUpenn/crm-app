import type { SupabaseClient } from "@supabase/supabase-js";
import type { Stage } from "@/lib/stages";
import type { Deal } from "@/lib/types";

// What the pipeline board reads. The board shows only the columns that are
// open, so it reads only those columns' deals: a column's deals arrive when it
// is opened, and switching back to the window re-reads only the open columns.
// Every read is a full Supabase egress cost (the Free plan's 5 GB a month,
// withers-ventures-home docs/system-bom.md "Plan limits"); reading every open
// deal on every load and every window focus costs about 2 MB each time, nine
// tenths of it Closed Lost, Closed Below Min and Event Complete deals in
// columns that are hidden by default. Archived deals are never read.

export type StageDeals = { deals: Deal[]; error: string | null };

/** The open (not archived) deals in `stages`, by event date. No stages, no read. */
export async function loadStageDeals(
  supabase: SupabaseClient,
  stages: readonly Stage[],
): Promise<StageDeals> {
  if (stages.length === 0) return { deals: [], error: null };
  const { data, error } = await supabase
    .from("deals")
    .select("*")
    .eq("archived", 0)
    .in("stage", [...stages])
    .order("event_date", { ascending: true });
  if (error) return { deals: [], error: error.message };
  return { deals: (data ?? []) as Deal[], error: null };
}

/**
 * How many open deals there are in every column, shown or not, for the
 * board's "N hidden" count. A count only: no rows are read. Null if it fails:
 * the board then shows no hidden figure rather than a wrong one.
 */
export async function countOpenDeals(supabase: SupabaseClient): Promise<number | null> {
  const { count, error } = await supabase
    .from("deals")
    .select("id", { count: "exact", head: true })
    .eq("archived", 0);
  return error ? null : count;
}

/**
 * The board's deals after a fresh read of `stages`: every deal those stages
 * held before is replaced by `fresh`, and deals of other stages are kept. A
 * deal that left one of those stages elsewhere drops out; one that arrived is
 * added once.
 */
export function replaceStageDeals(
  prev: Deal[],
  stages: readonly Stage[],
  fresh: Deal[],
): Deal[] {
  const reread = new Set<string>(stages);
  const freshIds = new Set(fresh.map((d) => d.id));
  return [
    ...prev.filter((d) => !reread.has(d.stage) && !freshIds.has(d.id)),
    ...fresh,
  ];
}

/**
 * What the board does when its open columns change: `load` is the open columns
 * whose deals it does not hold yet, and `kept` the loaded columns still open.
 * A closed column is forgotten, so opening it again reads it fresh.
 */
export function stagesToLoad(
  visible: readonly Stage[],
  loaded: ReadonlySet<Stage>,
): { load: Stage[]; kept: Set<Stage> } {
  return {
    load: visible.filter((s) => !loaded.has(s)),
    kept: new Set(visible.filter((s) => loaded.has(s))),
  };
}

/**
 * The columns of a finished read that are still open. A column closed while
 * its read was in flight is not marked as held, so opening it again reads it
 * fresh instead of showing that read's rows.
 */
export function stillOpen(read: readonly Stage[], visible: readonly Stage[]): Stage[] {
  return read.filter((s) => visible.includes(s));
}
