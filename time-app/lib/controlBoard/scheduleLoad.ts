// Server-side reads for the Schedule page's labor line (bj-finance #695).
// Reads as the signed-in manager. The control board's own loader
// (loadBoard) supplies the settings, salaries and the trend's sales; this
// adds last year's days, which of the deals on the week's shifts are
// marketing deals (their shifts are marketing work, out of the line), the
// month's Training shifts (for the training budget), the rates of anyone on
// those or the week's shifts who is no longer active, and the
// week's closed days (store hours with their seasons, the Targets tab's
// closed days, "Business closed" notes), read as the Labor Hours Planning
// card reads them. loadCateringBookings below serves that card; the labor
// line reads no deal's quote.
//
// A read that fails is reported and what it fed shows as missing, never zero.
// A failed marketing-deal read says so and leaves the shifts on those deals
// to their position.

import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveOpenWindow, type ClosedDateRange, type StoreHoursException, type StoreHoursRow } from "@/lib/coverage";
import { loadStoreHoursSeasons, seasonHoursRows } from "@/lib/storeHoursSeasons";
import { BOOKED_STAGES, billedCrewHours, eventDay, isBooked, type DealRow } from "@/lib/metrics/catering";
import { loadBoard } from "./load";
import { trendFactor } from "./math";
import {
  addDays, DELIVERY_LOOKBACK_DAYS, isMarketingDeal, longDay, recentDelivery, scheduleLabor, TRAINING_POSITION, trainingMonth,
  type CateringBooking, type LaborPerson, type LaborShift, type ScheduleLabor, type TrainingMonth,
} from "./schedule";

/** `training` is null when the month's Training shifts could not be read (a problem says so). */
export type ScheduleLaborLoad = { ready: true; labor: ScheduleLabor; training: TrainingMonth | null; problems: string[] } | { ready: false; reason: string };

type ProfileLike = {
  id: string;
  full_name: string | null;
  hourly_rate: number | string | null;
  pay_type?: "hourly" | "salaried" | null;
  active: boolean;
  is_overhead?: boolean;
};
type ShiftTypeLike = { name: string; in_store?: boolean | null };

const DEAL_COLUMNS = "id, stage, payment_status, event_date, created_at, subtotal_pretax, total_with_tax, amount_paid, company, source, archived, labor_hours, staff_count";

export type BookingDeal = DealRow & { labor_hours: number | string | null; staff_count: number | string | null };

/** A profiles row as the labor math reads it. */
export const PROFILE_COLUMNS = "id, full_name, hourly_rate, pay_type, active, is_overhead";

export function laborPerson(p: ProfileLike): LaborPerson {
  return {
    id: p.id,
    name: p.full_name ?? "Unnamed",
    hourly_rate: p.hourly_rate == null ? null : Number(p.hourly_rate),
    pay_type: p.pay_type ?? null,
    active: p.active,
    overhead: p.is_overhead === true,
  };
}

export async function loadScheduleLabor(
  supabase: SupabaseClient,
  week: { weekStart: string; today: string; shifts: LaborShift[]; employees: ProfileLike[]; shiftTypes: ShiftTypeLike[] },
): Promise<ScheduleLaborLoad> {
  const { weekStart, today } = week;
  const dates = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const weekEnd = dates[6];
  // The trend is the last full month before the week (or before today, for a week still ahead).
  const trendDay = weekStart < today ? weekStart : today;
  // Training is budgeted by the month: the one most of the week falls in.
  const month = dates[3].slice(0, 7);
  const [board, trainingRes] = await Promise.all([loadBoard(supabase, trendDay), loadTrainingShifts(supabase, month)]);
  if (!board.ready) return { ready: false, reason: board.reason };
  const problems = [...board.problems];
  if (trainingRes.error) problems.push(`Training shifts could not be read, so the training budget is not shown: ${trainingRes.error.message}`);
  const trainingShifts = (trainingRes.data as LaborShift[] | null) ?? [];

  // Everyone active, plus anyone on this week's shifts or the month's training who is not (their shift still costs).
  const people = new Map<string, LaborPerson>(week.employees.map((e) => [e.id, laborPerson(e)]));
  const absent = [...new Set([...week.shifts, ...trainingShifts].map((s) => s.employee_id).filter((id): id is string => !!id && !people.has(id)))];

  const dealIds = [...new Set(week.shifts.map((s) => s.deal_id).filter((id): id is number => id != null))];

  // The delivery share: the four weeks before the week (or before today, for a week still ahead), or the latest on file before that.
  const shareTo = addDays(trendDay, -1);
  const [absentRes, lastYearRes, recentRes, marketing, closedDays] = await Promise.all([
    absent.length
      ? supabase.from("profiles").select(PROFILE_COLUMNS).in("id", absent)
      : Promise.resolve({ data: [], error: null }),
    supabase.from("sales_daily_in_store").select("day, in_store, delivery").gte("day", addDays(weekStart, -364)).lte("day", addDays(weekEnd, -364)),
    supabase.from("sales_daily_in_store").select("day, in_store, delivery").gte("day", addDays(shareTo, 1 - DELIVERY_LOOKBACK_DAYS)).lte("day", shareTo),
    loadMarketingDeals(supabase, dealIds),
    loadClosedDays(supabase, dates),
  ]);

  if (absentRes.error) problems.push(`Staff on this week's shifts could not be read: ${absentRes.error.message}`);
  for (const p of (absentRes.data as ProfileLike[] | null) ?? []) people.set(p.id, laborPerson(p));

  type SalesRow = { day: string; in_store: number | string; delivery: number | string | null };
  const inStoreByDay = new Map<string, number>();
  const deliveryByDay = new Map<string, number>();
  if (lastYearRes.error) problems.push(`Last year's daily sales could not be read: ${lastYearRes.error.message}`);
  for (const r of (lastYearRes.data as SalesRow[] | null) ?? []) {
    inStoreByDay.set(r.day, Number(r.in_store));
    if (r.delivery != null) deliveryByDay.set(r.day, Number(r.delivery));
  }
  if (recentRes.error) problems.push(`Recent daily sales could not be read, so last year's delivery is not known: ${recentRes.error.message}`);
  const { share, olderDays } = recentDelivery(((recentRes.data as SalesRow[] | null) ?? []).map((r) => ({ day: r.day, in_store: Number(r.in_store), delivery: r.delivery == null ? null : Number(r.delivery) })), shareTo);

  if (marketing.problem) problems.push(marketing.problem);
  if (closedDays.problem) problems.push(closedDays.problem);
  // Said only when a day of this week is estimated from the share.
  if (olderDays && dates.some((d) => !closedDays.closed.has(d) && inStoreByDay.has(addDays(d, -364)) && !deliveryByDay.has(addDays(d, -364)))) {
    problems.push(`Recent delivery sales are not on file yet, so the target estimates delivery from ${longDay(olderDays.from)} to ${longDay(olderDays.to)}.`);
  }

  const labor = scheduleLabor({
    dates,
    shifts: week.shifts,
    people,
    inStoreByName: new Map(week.shiftTypes.map((t) => [t.name, t.in_store !== false])),
    settings: board.settings,
    salaries: board.salaries,
    salaried: board.salaried,
    trend: trendFactor(trendDay, board.monthly, board.daily),
    inStoreByDay,
    deliveryByDay,
    deliveryShare: share,
    marketingDeals: marketing.ids,
    closedDays: closedDays.closed,
  });
  const training = trainingRes.error ? null : trainingMonth(month, trainingShifts, people, board.settings);
  return { ready: true, labor, training, problems };
}

/** The Training shifts around `month` (a day's slack each side for the time zone; trainingMonth keeps the month's own, and only the shifts whose position is Training, case and spaces aside). */
function loadTrainingShifts(supabase: SupabaseClient, month: string) {
  const first = `${month}-01`;
  return supabase
    .from("shifts")
    .select("id, employee_id, starts_at, ends_at, position")
    .ilike("position", `%${TRAINING_POSITION}%`)
    .gte("starts_at", `${first}T00:00:00Z`)
    .lt("starts_at", `${addDays(first, 32)}T12:00:00Z`);
}

/**
 * The ids among `dealIds` (the deals on the week's shifts) that are marketing
 * deals (isMarketingDeal). A failed read says so and returns none, so those
 * shifts count by their position alone.
 */
async function loadMarketingDeals(supabase: SupabaseClient, dealIds: number[]): Promise<{ ids: Set<number>; problem: string | null }> {
  const ids = new Set<number>();
  for (let k = 0; k < dealIds.length; k += ID_CHUNK) {
    const res = await supabase.from("deals").select("id, event_type, stage").in("id", dealIds.slice(k, k + ID_CHUNK));
    if (res.error) {
      return { ids: new Set(), problem: `Marketing deals could not be read, so shifts on a deal count by their position alone: ${res.error.message}` };
    }
    for (const d of (res.data as { id: number; event_type: string | null; stage: string | null }[] | null) ?? []) if (isMarketingDeal(d)) ids.add(d.id);
  }
  return { ids, problem: null };
}

/**
 * The dates among `dates` the store is closed, resolved as the Labor Hours
 * Planning card resolves them (lib/coverage.ts resolveOpenWindow): a
 * "Business closed" note, a closed day or special hours from the Targets tab,
 * the season or weekly pattern in force. A failed read says so and counts
 * no day closed, so every day is projected as open rather than guessed.
 */
async function loadClosedDays(supabase: SupabaseClient, dates: string[]): Promise<{ closed: Set<string>; problem: string | null }> {
  const from = dates[0];
  const to = dates[dates.length - 1];
  const [hours, seasons, exceptions, notes] = await Promise.all([
    supabase.from("store_hours").select("weekday, is_closed, opens, closes"),
    loadStoreHoursSeasons(supabase),
    supabase.from("store_hours_exceptions").select("date, label, is_closed, opens, closes").gte("date", from).lte("date", to),
    supabase.from("annotations").select("title, start_date, end_date").eq("business_closed", true).lte("start_date", to).gte("end_date", from),
  ]);
  const error = hours.error?.message ?? seasons.error ?? exceptions.error?.message ?? notes.error?.message;
  if (error) return { closed: new Set(), problem: `Closed days could not be read, so every day is projected as open: ${error}` };
  const storeHours = [...((hours.data ?? []) as StoreHoursRow[]), ...seasonHoursRows(seasons.seasons)];
  const closed = dates.filter(
    (d) => resolveOpenWindow(d, storeHours, (exceptions.data ?? []) as StoreHoursException[], (notes.data ?? []) as ClosedDateRange[]).state === "closed",
  );
  return { closed: new Set(closed), problem: null };
}

const PAGE = 1000; // PostgREST's row cap per request
const ID_CHUNK = 200; // deal ids per read, to keep the URL short

/**
 * The booked catering deals with an event day from `from` to `to` (New York),
 * each with the crew hours billed on it (deals.labor_hours x staff_count). A
 * deal counts when there is evidence it is booked (isBooked, with its stage
 * history). The Labor Hours Planning card (bj-finance #742) reads them here. A
 * read that fails returns null and says why, so the card shows its booked band
 * as missing, never as no catering.
 */
export async function loadCateringBookings(
  supabase: SupabaseClient,
  from: string,
  to: string,
  today: string,
): Promise<{ catering: CateringBooking[] | null; problems: string[] }> {
  const fail = (message: string) => ({ catering: null, problems: [`Catering bookings could not be read: ${message}`] });
  const deals: BookingDeal[] = [];
  for (let page = 0; ; page++) {
    const res = await supabase
      .from("deals")
      .select(DEAL_COLUMNS)
      .gte("event_date", from)
      .lte("event_date", `${to}T23:59:59`)
      .order("id")
      .range(page * PAGE, (page + 1) * PAGE - 1);
    if (res.error) return fail(res.error.message);
    const rows = (res.data as BookingDeal[] | null) ?? [];
    deals.push(...rows);
    if (rows.length < PAGE) break;
  }
  const bookedBefore = new Set<number>();
  for (let k = 0; k < deals.length; k += ID_CHUNK) {
    const ev = await supabase
      .from("deal_events")
      .select("deal_id, new_value")
      .eq("field", "stage")
      .in("new_value", BOOKED_STAGES)
      .in("deal_id", deals.slice(k, k + ID_CHUNK).map((d) => d.id));
    if (ev.error) return fail(ev.error.message);
    for (const e of (ev.data as { deal_id: number }[] | null) ?? []) bookedBefore.add(e.deal_id);
  }
  return { catering: bookingsFrom(deals, bookedBefore, from, to, today), problems: [] };
}

/**
 * The booked deals among `deals` with an event day from `from` to `to`, each
 * with its billed crew hours: the rule loadCateringBookings applies, apart
 * from its reads, so another reader of the same rows (the Labor Hours
 * Planning local preview, bj-finance #742) books them identically.
 * `bookedBefore` holds the ids whose stage history shows a booked stage.
 */
export function bookingsFrom(deals: BookingDeal[], bookedBefore: Set<number>, from: string, to: string, today: string): CateringBooking[] {
  const catering: CateringBooking[] = [];
  for (const d of deals) {
    const day = eventDay(d);
    if (d.archived || !day || day < from || day > to || !isBooked(d, today, bookedBefore)) continue;
    catering.push({ id: d.id, day, billedHours: billedCrewHours(d) });
  }
  return catering;
}
