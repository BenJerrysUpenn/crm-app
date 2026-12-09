import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getProfile } from "@/lib/auth";
import TopBar from "@/components/TopBar";
import ScheduleBoard from "@/components/ScheduleBoard";
import type { Profile, ShiftWithEmployee, Location, ShiftRequest, ShiftType, Annotation } from "@/lib/types";
import { isManagerRole } from "@/lib/roles";
import type { AvailabilityRow } from "@/lib/availabilityCheck";
import { loadAvailabilityRows } from "@/lib/availabilityRows";
import { loadScheduleLabor, type ScheduleLaborLoad } from "@/lib/controlBoard/scheduleLoad";
import { nyToday } from "@/lib/metrics/dates";
import { inactiveOwnersOfShifts } from "@/lib/inactiveShifts";
import { loadEventNames, loadLinkedEvents, loadScheduleEvents } from "@/lib/shiftEventLink";
import type { ScheduleEvent } from "@/lib/scheduleEvents";

export const dynamic = "force-dynamic";
// force-dynamic alone does not stop Next caching the fetches a page makes (see
// lib/supabase/admin.ts). The event badges are worked out from these reads, so
// a badge must not outlive the link that answered it.
export const fetchCache = "force-no-store";

const TZ = "America/New_York";

function addDays(d: string, n: number) {
  const x = new Date(d + "T00:00:00Z");
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}
// Sunday (YYYY-MM-DD, Eastern) of the week containing the given date string,
// or of "today in Eastern" when none is given.
function sundayOf(dateStr?: string): string {
  const day = dateStr ?? new Date().toLocaleDateString("en-CA", { timeZone: TZ });
  const dow = new Date(day + "T12:00:00Z").getUTCDay();
  return addDays(day, -dow);
}

export default async function SchedulePage({
  searchParams,
}: {
  searchParams: { week?: string };
}) {
  const profile = await getProfile();
  if (!profile) redirect("/login");
  const supabase = createClient();
  const isManager = isManagerRole(profile.role);

  const weekStart = sundayOf(searchParams.week);
  const weekEnd = addDays(weekStart, 7);
  // Query a window padded a day on each side, then bucket precisely by Eastern
  // date on the client. Avoids UTC-vs-Eastern off-by-one-day drift.
  const qStart = addDays(weekStart, -1) + "T00:00:00Z";
  const qEnd = addDays(weekStart, 8) + "T00:00:00Z";

  let q = supabase
    .from("shifts")
    .select("*, profiles(id, full_name)")
    .gte("starts_at", qStart)
    .lt("starts_at", qEnd)
    .order("starts_at", { ascending: true });
  // Employees see their own shifts plus any open (unassigned) ones. Every shift
  // is written published (there are no drafts); the filter stays so a shift
  // left over from before drafts were removed is still never shown half-made.
  if (!isManager)
    q = q.eq("published", true).or(`employee_id.eq.${profile.id},employee_id.is.null`);
  const { data: shifts } = await q;

  // Pending drop requests: managers see all (with who + which shift); employees
  // see their own (to show a "drop requested" badge on the shift).
  let dropReqs: (ShiftRequest & { profiles?: Pick<Profile, "id" | "full_name"> })[] = [];
  if (isManager) {
    const { data } = await supabase
      .from("shift_requests")
      .select("*, profiles(id, full_name)")
      .eq("status", "pending")
      .order("created_at", { ascending: true });
    dropReqs = (data as typeof dropReqs) ?? [];
  } else {
    const { data } = await supabase
      .from("shift_requests")
      .select("*")
      .eq("employee_id", profile.id)
      .eq("status", "pending");
    dropReqs = (data as typeof dropReqs) ?? [];
  }

  const { data: shiftTypesData } = await supabase
    .from("shift_types")
    .select("*")
    .eq("active", true)
    .order("sort_order", { ascending: true });
  const shiftTypes = (shiftTypesData as ShiftType[]) ?? [];

  // Annotations overlapping the visible week.
  const { data: annData } = await supabase
    .from("annotations")
    .select("*")
    .lte("start_date", addDays(weekStart, 6))
    .gte("end_date", weekStart)
    .order("start_date", { ascending: true });
  const annotations = (annData as Annotation[]) ?? [];

  let employees: Profile[] = [];
  // People off the schedule who still hold a shift in this window: the grid
  // gives them a flagged row so the shift never disappears (lib/inactiveShifts.ts).
  let inactiveEmployees: Profile[] = [];
  let locations: Location[] = [];
  let availability: AvailabilityRow[] = [];
  if (isManager) {
    const { data: emps } = await supabase
      .from("profiles")
      .select("*")
      .eq("active", true)
      .order("full_name", { ascending: true });
    employees = (emps as Profile[]) ?? [];
    const strayIds = inactiveOwnersOfShifts((shifts as ShiftWithEmployee[]) ?? [], employees.map((e) => e.id));
    if (strayIds.length > 0) {
      const { data: stray } = await supabase.from("profiles").select("*").in("id", strayIds).order("full_name", { ascending: true });
      inactiveEmployees = (stray as Profile[]) ?? [];
    }
    const { data: locs } = await supabase.from("locations").select("*").order("id");
    locations = (locs as Location[]) ?? [];
    // Everyone's availability + time off for the week, to show while scheduling:
    // dated rows (padded a day each side for overnight shifts) AND weekly rows.
    // Weekly rows are what the "Repeats every …" toggle writes; reading only
    // dated rows made everyone on a weekly pattern look like they had nothing.
    const load = await loadAvailabilityRows(supabase, { from: addDays(weekStart, -1), to: weekEnd });
    availability = load.ok ? load.rows : [];
  }

  // Everyone: the event names on linked shifts' chips, for the shifts this person
  // was just allowed to read. Only the names reach the browser.
  const linkedIds = Array.from(
    new Set(((shifts as ShiftWithEmployee[]) ?? []).map((s) => s.deal_id).filter((id): id is number => id != null)),
  );
  const eventNames = await loadEventNames(linkedIds);

  // Manager only: the week's events, for the popup's event dropdown and the
  // badges (lib/scheduleEvents.ts). Staff never get these. A failed read
  // is null, which shows no badge and leaves every link alone.
  let weekEvents: ScheduleEvent[] | null = [];
  let linkedEvents: ScheduleEvent[] | null = [];
  if (isManager) {
    [weekEvents, linkedEvents] = await Promise.all([
      loadScheduleEvents(supabase, weekStart, addDays(weekStart, 6)),
      loadLinkedEvents(supabase, linkedIds),
    ]);
  }

  // Manager only: the week against the labor target (bj-finance #695).
  let labor: ScheduleLaborLoad | null = null;
  if (isManager) {
    try {
      labor = await loadScheduleLabor(supabase, {
        weekStart,
        today: nyToday(),
        shifts: (shifts as ShiftWithEmployee[]) ?? [],
        employees,
        shiftTypes,
      });
    } catch (e) {
      labor = { ready: false, reason: (e as { message?: string })?.message ?? String(e) };
    }
  }

  return (
    <div className="min-h-screen flex flex-col">
      <TopBar email={profile.full_name ?? ""} role={profile.role} name={profile.full_name ?? ""} />
      <main className="flex-1">
        {/* Managers get the full width: the week grid is 7 days plus a staff
            column and should not need a sideways scroll on a laptop. Staff
            keep the narrow centred column. */}
        <div className={isManager ? "px-4 lg:px-6 py-6" : "mx-auto max-w-5xl px-4 py-6"}>
          <ScheduleBoard
            isManager={isManager}
            weekStart={weekStart}
            shifts={(shifts as ShiftWithEmployee[]) ?? []}
            employees={employees}
            inactiveEmployees={inactiveEmployees}
            locations={locations}
            dropRequests={dropReqs}
            shiftTypes={shiftTypes}
            availability={availability}
            annotations={annotations}
            labor={labor}
            weekEvents={weekEvents}
            linkedEvents={linkedEvents}
            today={nyToday()}
            eventNames={eventNames}
          />
        </div>
      </main>
    </div>
  );
}
