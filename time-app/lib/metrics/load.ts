// Everything the Metrics page draws, read once per page load as the
// signed-in manager (bj-finance #671). Each widget then slices what it needs
// for its own period and stream on the client, so changing a setting never
// waits on the network.
//
// Two halves:
//   loadMetricsInputs  the Supabase reads (deals, stage history, punches,
//                      shifts, people, outreach events, targets). A section
//                      that fails is reported in `problems` and drawn as
//                      "could not load", never as zeros.
//   buildMetricsData   pure arithmetic over those rows (tested).
//
// Deals, deal_events and outreach_events belong to the CRM in the same
// Postgres and are readable by managers through its RLS policies.

import type { SupabaseClient } from "@supabase/supabase-js";
import { isMissingTable } from "@/lib/storeHours";
import { addDays, addMonths, lastMonths, lastWeeks, monthEnd, nyToday } from "./dates.ts";
import { arSummary, cateringByDay, suspectDeals, type ArSummary, type DealRow } from "./catering.ts";
import { labourByWeek, type LabourWeek, type PersonRow, type PunchRow } from "./labour.ts";
import { forwardCatering, type ForwardDay, type ShiftRow } from "./forward.ts";
import { leadsByWeek, outreachByWeek, quoteToBooking, type LeadWeek, type OutreachEventRow, type OutreachWeek, type QuoteCohort } from "./funnel.ts";
import { MONTHS, MONTHS_AHEAD, WEEKS, periodCount } from "./series.ts";
import { METRICS } from "./widgets.ts";
import type { SalesTargetRow } from "./targets.ts";
import { parseCash, parseClosedMonth, parseDaily, type ClosedMonth, type DailySnapshot } from "./feed.ts";
import { closedDaysIn, laborVsTarget, laborWindow, type LaborDayRow, type LaborTargetInputs, type LaborTargetWeek, type SalesDayRow } from "./laborTarget.ts";
import { defaultLaborRange, laborWeekStarts, type WeekRange } from "./weekRange.ts";
import type { ClosedDateRange, StoreHoursException } from "@/lib/coverage";
import { loadBoard } from "@/lib/controlBoard/load";
import { isMarketingDeal } from "@/lib/controlBoard/schedule";
import { eventsInForce, laborHoursPlanning, type LaborPlanning } from "./laborPlanning";
import type { ConcessionEventRow } from "@/lib/controlBoard/planningInputs";
import { nyMidnight, paged } from "./supabaseReads";
import { loadLaborPlanningRows, planningInputsFrom, type LaborPlanningRows } from "./laborPlanningLoad";
import { PASS_RUN_COLUMNS, parsePassRun, type PassRun } from "./passHistory.ts";
import { queueDaysFrom, type QueueDayRow } from "./queueQuality.ts";

/** What the page's data spans on `today`: the weeks and months behind it, and the days from the first of those months to the end of the last month ahead. */
function metricsWindow(today: string): { weeks: string[]; months: string[]; from: string; to: string } {
  const weeks = lastWeeks(today, WEEKS);
  const months = lastMonths(today, MONTHS);
  return { weeks, months, from: months[0], to: monthEnd(addMonths(today, MONTHS_AHEAD)) };
}

/** Deals are read by event date from the earlier of the page's first month and Labor vs target's first week, so every week on offer has its catering sales. */
export function dealsFrom(today: string): string {
  const page = metricsWindow(today).from;
  const labor = laborWindow(today).from;
  return labor < page ? labor : page;
}

export type StageEventRow = { deal_id: number; new_value: string | null };

export type MetricsInputs = {
  today: string;
  deals: DealRow[] | null;
  stageEvents: StageEventRow[] | null;
  punches: PunchRow[] | null;
  shifts: ShiftRow[] | null;
  people: PersonRow[] | null;
  outreach: OutreachEventRow[] | null;
  targets: SalesTargetRow[] | null;
  /** Labor vs target's reads: the paid hourly actuals, the daily in-store sales and the control board. */
  laborTarget: Omit<LaborTargetInputs, "today" | "catering"> | null;
  /** Labor Hours Planning's reads (bj-finance #742); null when they failed (named in problems). */
  laborPlanning: LaborPlanningRows | null;
  feed: FeedInputs;
  /** The bookkeeping pass history (bj-finance #937, migration 56). */
  passRuns: PassRunsData;
  /** The queue tiles' counts (withers-ventures-home #881, crm/021). */
  queueDays: QueueDaysData;
  problems: string[];
};

/**
 * public.metric_queue_days (crm/021) as read: not set up yet, unreadable, or
 * its rows from `from` on. The longest period the card offers, 90 days, is
 * read once; a card set to 30 days slices it.
 */
export type QueueDaysData =
  | { status: "not_enabled" }
  | { status: "unreadable"; message: string }
  | { status: "ok"; from: string; rows: QueueDayRow[] };

/** The longest period the queue card offers: what the page reads. */
export const QUEUE_DAYS_PERIOD = Math.max(...METRICS.queue_quality.periods.map(periodCount));

/** public.bookkeeping_pass_runs as read: not set up yet, unreadable, or the runs of the last few months. */
export type PassRunsData =
  | { status: "not_enabled" }
  | { status: "unreadable"; message: string }
  | { status: "ok"; runs: PassRun[] };

/** The finance feed as read: raw rows, parsed in buildMetricsData. */
export type FeedInputs =
  | { status: "not_enabled" }
  | { status: "unreadable"; message: string }
  | {
      status: "read";
      latestDaily: { period: string; built_at: string; payload: unknown } | null;
      cashHistory: { period: string; built_at: string; cash: unknown }[];
      closedMonths: { period: string; built_at: string; payload: unknown }[];
    };

export type FeedData =
  | { status: "not_enabled" | "empty" }
  | { status: "unreadable"; message: string }
  | { status: "unrecognised"; builtAt: string }
  | {
      status: "ok";
      builtAt: string | null;
      daily: DailySnapshot | null;
      /** On hand at the end of each day the feed has published, oldest first. */
      cashHistory: { day: string; onHand: number }[];
      /** Latest publish per closed month, oldest first. */
      closedMonths: ClosedMonth[];
    };

export type SuspectDeal = { id: number; company: string | null; eventDay: string | null };

export type MetricsData = {
  today: string;
  /** public.sales_targets, the only source; null when it could not be read (named in problems). */
  targets: SalesTargetRow[] | null;
  catering: null | {
    from: string;
    to: string;
    byDay: Record<string, number>;
    estimatedIds: number[];
    missingValueIds: number[];
    suspect: SuspectDeal[];
  };
  ar: ArSummary | null;
  labour: null | { weeks: LabourWeek[]; openPunches: number };
  forward: null | { days: ForwardDay[]; overdue: number; uncostedShifts: number };
  leads: LeadWeek[] | null;
  outreach: OutreachWeek[] | null;
  quotes: QuoteCohort[] | null;
  /** Labor vs target for each week on offer, oldest first, and the range a card shows until one is chosen. */
  laborTarget: null | { weeks: LaborTargetWeek[]; defaultRange: WeekRange };
  /** Labor Hours Planning: 52 weeks ahead from this one; a card shows its first `weeks`. */
  laborPlanning: LaborPlanning | null;
  feed: FeedData;
  passRuns: PassRunsData;
  queueDays: QueueDaysData;
  problems: string[];
};

const DEAL_COLUMNS = "id, stage, payment_status, event_date, created_at, subtotal_pretax, total_with_tax, amount_paid, company, source, lead_source, archived, event_type";

export async function loadMetricsInputs(supabase: SupabaseClient, now: Date = new Date()): Promise<MetricsInputs> {
  const today = nyToday(now);
  const { weeks, from: firstMonth, to: lastDay } = metricsWindow(today);
  const firstWeek = weeks[0];
  const problems: string[] = [];

  async function attempt<T>(label: string, run: () => Promise<T>): Promise<T | null> {
    try {
      return await run();
    } catch (e) {
      problems.push(`${label}: ${(e as { message?: string })?.message ?? String(e)}`);
      return null;
    }
  }

  const [byEvent, byCreated, stageEvents, punches, shifts, people, outreach, targets, laborTarget, laborPlanning, feed, passRuns, queueDays] = await Promise.all([
    attempt("catering deals", () =>
      paged<DealRow>(() =>
        supabase.from("deals").select(DEAL_COLUMNS).gte("event_date", dealsFrom(today)).lte("event_date", `${lastDay}T23:59:59`).order("id"),
      ),
    ),
    attempt("new enquiries", () =>
      paged<DealRow>(() => supabase.from("deals").select(DEAL_COLUMNS).gte("created_at", firstMonth).order("id")),
    ),
    attempt("deal stage history", () =>
      paged<StageEventRow>(() =>
        supabase
          .from("deal_events")
          .select("deal_id, new_value")
          .eq("field", "stage")
          .in("new_value", ["Sent Quote", "Booked Unpaid", "Booked Paid"])
          .gte("at", addMonths(firstMonth, -6))
          .order("id"),
      ),
    ),
    attempt("time clock", () =>
      paged<PunchRow>(() =>
        supabase.from("time_entries").select("employee_id, clock_in_at, clock_out_at, shift_id").gte("clock_in_at", nyMidnight(firstWeek)).order("id"),
      ),
    ),
    attempt("shifts", () =>
      paged<ShiftRow>(() =>
        supabase
          .from("shifts")
          .select("id, employee_id, starts_at, ends_at, position, deal_id")
          .gte("starts_at", nyMidnight(addDays(firstWeek, -1)))
          .lte("starts_at", nyMidnight(addDays(today, 15)))
          .order("id"),
      ),
    ),
    attempt("people", async () => {
      const { data, error } = await supabase.from("profiles").select("id, hourly_rate, pay_type");
      if (error) throw error;
      return (data ?? []) as PersonRow[];
    }),
    attempt("outreach", () =>
      paged<OutreachEventRow>(() =>
        supabase.from("outreach_events").select("event, occurred_at").in("event", ["sequenced", "replied"]).gte("occurred_at", nyMidnight(firstWeek)).order("id"),
      ),
    ),
    attempt("sales targets", async () => {
      const { data, error } = await supabase.from("sales_targets").select("month, stream, amount, basis, provisional, measure");
      if (error) throw error;
      return ((data ?? []) as SalesTargetRow[]).map((r) => ({ ...r, amount: Number(r.amount) }));
    }),
    attempt("labor vs target", () => loadLaborTarget(supabase, today)),
    attempt("labor hours planning", () => loadLaborPlanningRows(supabase, today)),
    loadFeed(supabase, addDays(today, -95), addMonths(today, -13)),
    loadPassRuns(supabase, addDays(today, -95)),
    loadQueueDays(supabase, queueDaysFrom(today, QUEUE_DAYS_PERIOD)),
  ]);

  let deals: DealRow[] | null = null;
  if (byEvent && byCreated) {
    const merged = new Map<number, DealRow>();
    for (const d of [...byEvent, ...byCreated]) merged.set(d.id, d);
    deals = [...merged.values()];
  }

  if (laborPlanning) problems.push(...laborPlanning.problems);

  return { today, deals, stageEvents, punches, shifts, people, outreach, targets, laborTarget, laborPlanning, feed, passRuns, queueDays, problems };
}

/**
 * Labor vs target (bj-finance #696): public.labor_daily_actuals (migration
 * 46) and public.sales_daily_in_store (migration 41, with its delivery
 * column, migration 61) over the weeks on offer, with each day's catering
 * split (migration 59), marketing split (migration 60), training split
 * (migration 62) and concessions split (migration 64), and the control board's settings, salaries and fixed-payroll people (loadBoard, the same
 * reads the Targets tab makes). Any of them failing fails the card: a target
 * without its actuals, or the reverse, is not shown. Catering sales come
 * from the deals the page already reads (buildMetricsData). The days the shop
 * was shut (closed store_hours_exceptions and "Business closed" notes) put
 * their salaried pay beside each week's bar, not in it (Alina, 2026-12-09).
 * Concession events (migration 47; none before it) are read beside the store,
 * their net sales on their days, as each stands today: the actual once
 * entered, else the estimate (Alina, 2026-12-26).
 */
async function loadLaborTarget(supabase: SupabaseClient, today: string): Promise<Omit<LaborTargetInputs, "today" | "catering">> {
  const { from, to } = laborWindow(today);
  const [labor, sales, board, exceptions, notes, events] = await Promise.all([
    paged<Record<string, unknown>>(() =>
      supabase
        .from("labor_daily_actuals")
        .select("day, hours, wages, catering_premium, solo_close, catering_hours, catering_wages, marketing_hours, marketing_wages, training_hours, training_wages, concession_hours, concession_wages")
        .gte("day", from)
        .lte("day", to)
        .order("day"),
    ),
    paged<Record<string, unknown>>(() => supabase.from("sales_daily_in_store").select("day, in_store, delivery").gte("day", from).lte("day", to).order("day")),
    loadBoard(supabase, today),
    supabase.from("store_hours_exceptions").select("date, label, is_closed").eq("is_closed", true).gte("date", from).lte("date", to),
    supabase.from("annotations").select("title, start_date, end_date").eq("business_closed", true).lte("start_date", to).gte("end_date", from),
    supabase.from("concession_events").select("*"),
  ]);
  if (!board.ready) throw new Error(board.reason);
  if (exceptions.error) throw new Error(`store-hours exceptions: ${exceptions.error.message}`);
  if (notes.error) throw new Error(`"Business closed" notes: ${notes.error.message}`);
  if (events.error && !isMissingTable(events.error)) throw new Error(`concession events: ${events.error.message}`);
  return {
    concessions: eventsInForce((events.data ?? []) as ConcessionEventRow[], today),
    labor: labor.map(
      (r): LaborDayRow => ({
        day: String(r.day),
        hours: Number(r.hours),
        wages: Number(r.wages),
        catering_premium: Number(r.catering_premium),
        solo_close: Number(r.solo_close),
        catering_hours: r.catering_hours == null ? null : Number(r.catering_hours),
        catering_wages: r.catering_wages == null ? null : Number(r.catering_wages),
        marketing_hours: r.marketing_hours == null ? null : Number(r.marketing_hours),
        marketing_wages: r.marketing_wages == null ? null : Number(r.marketing_wages),
        training_hours: r.training_hours == null ? null : Number(r.training_hours),
        training_wages: r.training_wages == null ? null : Number(r.training_wages),
        concession_hours: r.concession_hours == null ? null : Number(r.concession_hours),
        concession_wages: r.concession_wages == null ? null : Number(r.concession_wages),
      }),
    ),
    sales: sales.map((r): SalesDayRow => ({ day: String(r.day), in_store: Number(r.in_store), delivery: r.delivery == null ? null : Number(r.delivery) })),
    settings: board.settings,
    salaries: board.salaries,
    salaried: board.salaried,
    closedDays: closedDaysIn(from, to, (exceptions.data ?? []) as StoreHoursException[], (notes.data ?? []) as ClosedDateRange[]),
  };
}

/** Reads public.metrics_snapshots (migration 40): the latest daily, the daily cash history, the closed months. */
async function loadFeed(supabase: SupabaseClient, cashFrom: string, monthsFrom: string): Promise<FeedInputs> {
  try {
    const latest = await supabase
      .from("metrics_snapshots")
      .select("period, built_at, payload")
      .eq("kind", "daily")
      .order("period", { ascending: false })
      .order("built_at", { ascending: false })
      .limit(1);
    if (latest.error) return isMissingTable(latest.error) ? { status: "not_enabled" } : { status: "unreadable", message: latest.error.message };
    const [cash, months] = await Promise.all([
      supabase
        .from("metrics_snapshots")
        .select("period, built_at, cash:payload->cash")
        .eq("kind", "daily")
        .gte("period", cashFrom)
        .order("period")
        .order("built_at"),
      supabase.from("metrics_snapshots").select("period, built_at, payload").eq("kind", "closed_month").gte("period", monthsFrom).order("period").order("built_at"),
    ]);
    if (cash.error) return { status: "unreadable", message: cash.error.message };
    if (months.error) return { status: "unreadable", message: months.error.message };
    return {
      status: "read",
      latestDaily: ((latest.data ?? [])[0] as { period: string; built_at: string; payload: unknown } | undefined) ?? null,
      cashHistory: (cash.data ?? []) as { period: string; built_at: string; cash: unknown }[],
      closedMonths: (months.data ?? []) as { period: string; built_at: string; payload: unknown }[],
    };
  } catch (e) {
    return { status: "unreadable", message: (e as Error).message };
  }
}

/** Reads public.bookkeeping_pass_runs (migration 56) from `from` on: every pass's runs, oldest first. */
export async function loadPassRuns(supabase: SupabaseClient, from: string): Promise<PassRunsData> {
  try {
    const rows = await paged<Record<string, unknown>>(() =>
      supabase.from("bookkeeping_pass_runs").select(PASS_RUN_COLUMNS).gte("run_date", from).order("run_date").order("id"),
    );
    return { status: "ok", runs: rows.map(parsePassRun).filter((r): r is PassRun => r != null) };
  } catch (e) {
    const error = e as { message?: string; code?: string };
    if (isMissingTable(error)) return { status: "not_enabled" };
    return { status: "unreadable", message: error?.message ?? String(e) };
  }
}

/**
 * The queue tiles' counts (withers-ventures-home #881): public.metric_queue_days
 * (crm/021), which a manager may call and which reads the closed deviation log
 * for them. Until crm/021 is applied PostgREST answers that there is no such
 * function, and the card says it is not set up yet.
 */
export async function loadQueueDays(supabase: SupabaseClient, from: string): Promise<QueueDaysData> {
  try {
    const { data, error } = await supabase.rpc("metric_queue_days", { p_from: from });
    if (error) {
      if (isMissingFunction(error)) return { status: "not_enabled" };
      return { status: "unreadable", message: error.message };
    }
    return { status: "ok", from, rows: parseQueueDayRows(data) };
  } catch (e) {
    return { status: "unreadable", message: (e as Error).message };
  }
}

/** PostgREST's "no such function" (PGRST202), or Postgres's own (42883). */
export function isMissingFunction(error: { code?: string; message?: string } | null | undefined): boolean {
  return error?.code === "PGRST202" || error?.code === "42883";
}

/** The function's rows, keeping only well-formed ones. */
export function parseQueueDayRows(data: unknown): QueueDayRow[] {
  if (!Array.isArray(data)) return [];
  const out: QueueDayRow[] = [];
  for (const r of data as Record<string, unknown>[]) {
    const part = r?.part;
    if (part !== "misses" && part !== "items" && part !== "over_bar") continue;
    const n = Number(r.n);
    if (typeof r.name !== "string" || !Number.isFinite(n)) continue;
    const day = typeof r.day === "string" ? r.day.slice(0, 10) : null;
    if (part !== "over_bar" && !day) continue;
    out.push({ part, name: r.name, day, n });
  }
  return out;
}

export function buildFeed(f: FeedInputs): FeedData {
  if (f.status !== "read") return f;
  if (!f.latestDaily && f.closedMonths.length === 0) return { status: "empty" };
  const daily = f.latestDaily ? parseDaily(f.latestDaily.payload) : null;
  if (f.latestDaily && !daily) return { status: "unrecognised", builtAt: f.latestDaily.built_at };
  // Latest publish per day / per month wins (rows arrive oldest first).
  const cash = new Map<string, number>();
  for (const r of f.cashHistory) {
    const c = parseCash(r.cash);
    if (c) cash.set(c.as_of, c.on_hand);
  }
  const months = new Map<string, ClosedMonth>();
  for (const r of f.closedMonths) {
    const m = parseClosedMonth(r.payload);
    if (m) months.set(m.month, m);
  }
  return {
    status: "ok",
    builtAt: f.latestDaily?.built_at ?? null,
    daily,
    cashHistory: [...cash.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, onHand]) => ({ day, onHand })),
    closedMonths: [...months.values()].sort((a, b) => (a.month < b.month ? -1 : 1)),
  };
}

export function buildMetricsData(inputs: MetricsInputs): MetricsData {
  const { today } = inputs;
  const { weeks, months, from, to } = metricsWindow(today);

  const bookedBefore = new Set<number>();
  const quotedBefore = new Set<number>();
  for (const e of inputs.stageEvents ?? []) {
    if (e.new_value === "Sent Quote") quotedBefore.add(e.deal_id);
    else bookedBefore.add(e.deal_id);
  }

  const people = new Map((inputs.people ?? []).map((p) => [p.id, p]));
  const deals = inputs.deals;

  let catering: MetricsData["catering"] = null;
  let ar: ArSummary | null = null;
  let quotes: QuoteCohort[] | null = null;
  let leads: LeadWeek[] | null = null;
  if (deals) {
    const days = cateringByDay(deals, from, to, today, bookedBefore);
    catering = {
      from,
      to,
      byDay: days.byDay,
      estimatedIds: days.estimatedIds,
      missingValueIds: days.missingValueIds,
      suspect: suspectDeals(deals, today, bookedBefore).map((d) => ({ id: d.id, company: d.company, eventDay: d.event_date?.slice(0, 10) ?? null })),
    };
    ar = arSummary(deals, today, bookedBefore);
    leads = leadsByWeek(deals, weeks);
    quotes = quoteToBooking(deals, months, today, { quotedBefore, bookedBefore });
  }

  let labour: MetricsData["labour"] = null;
  if (inputs.punches && inputs.shifts && inputs.people) {
    const marketingDeals = new Set((deals ?? []).filter((d) => isMarketingDeal({ event_type: d.event_type ?? null, stage: d.stage })).map((d) => d.id));
    labour = labourByWeek(inputs.punches, inputs.shifts, marketingDeals, people, weeks);
  }

  let forward: MetricsData["forward"] = null;
  if (deals && inputs.shifts && inputs.people) {
    forward = forwardCatering(deals, inputs.shifts, people, today, bookedBefore);
  }

  return {
    today,
    targets: inputs.targets,
    catering,
    ar,
    labour,
    forward,
    leads,
    outreach: inputs.outreach ? outreachByWeek(inputs.outreach, weeks) : null,
    quotes,
    laborTarget:
      inputs.laborTarget && deals
      ? {
          weeks: laborVsTarget(laborWeekStarts(today), {
            today,
            catering: cateringByDay(deals, laborWindow(today).from, laborWindow(today).to, today, bookedBefore).byDay,
            ...inputs.laborTarget,
          }),
          defaultRange: defaultLaborRange(today),
        }
      : null,
    laborPlanning: inputs.laborPlanning ? laborHoursPlanning(planningInputsFrom(inputs.laborPlanning)) : null,
    feed: buildFeed(inputs.feed),
    passRuns: inputs.passRuns,
    queueDays: inputs.queueDays,
    problems: inputs.problems,
  };
}
