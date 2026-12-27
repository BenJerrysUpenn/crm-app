import { createClient } from "@/lib/supabase/server";
import { getProfile } from "@/lib/auth";
import { notifyManagers } from "@/lib/notify";
import { fmtDate } from "@/lib/format";
import { blockChange, queueAvailabilityChange } from "@/lib/availabilityNotice";
import { missingRepeatColumn, parseRepeatFrom, parseRepeatUntil, REPEAT_UNTIL_NOT_READY } from "@/lib/repeatUntil";
import { isManager } from "@/lib/roles";
import { randomUUID } from "crypto";
import { NextResponse } from "next/server";

function addDays(d: string, n: number) {
  const x = new Date(d + "T00:00:00Z");
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}
function todayEastern() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

// Add availability or ask for time off. It is the signed-in person's own unless
// the body names someone else (employee_id), which only a manager or owner may
// do, and only for a block: time off is asked for by the person themselves.
export async function POST(request: Request) {
  const profile = await getProfile();
  if (!profile) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const body = await request.json();
  const supabase = createClient();

  const employeeId: string = body.employee_id || profile.id;
  const forSomeoneElse = employeeId !== profile.id;
  if (forSomeoneElse) {
    if (!isManager(profile)) return NextResponse.json({ error: "Managers only" }, { status: 403 });
    if (body.start_date || body.is_available === false)
      return NextResponse.json({ error: "Time off has to be requested by the person taking it." }, { status: 400 });
  }

  // Time-off range: start_date .. end_date (inclusive) -> one row per day,
  // tied by a shared request_group so it can be approved/deleted as a unit.
  if (body.start_date) {
    const start: string = body.start_date;
    const end: string = body.end_date && body.end_date >= start ? body.end_date : start;

    // Block days inside a manager's "don't allow time off" annotation range.
    const noTimeOffDays = new Set<string>();
    const { data: anns } = await supabase
      .from("annotations")
      .select("start_date, end_date, no_time_off")
      .eq("no_time_off", true)
      .lte("start_date", end)
      .gte("end_date", start);
    for (let d = start; d <= end; d = addDays(d, 1)) {
      if ((anns ?? []).some((a) => d >= (a.start_date as string) && d <= (a.end_date as string))) {
        noTimeOffDays.add(d);
      }
    }

    const today = todayEastern();
    const group = randomUUID();
    const rows: Record<string, unknown>[] = [];
    for (let d = start; d <= end; d = addDays(d, 1)) {
      if (d < today) continue; // can't request off for past days
      if (noTimeOffDays.has(d)) continue; // manager blocked time off on this day
      rows.push({
        employee_id: profile.id,
        specific_date: d,
        is_available: body.is_available ?? false,
        note: body.note ?? null,
        status: body.status ?? "pending",
        request_group: group,
      });
      if (rows.length > 366) break; // safety
    }
    if (rows.length === 0) {
      return NextResponse.json(
        { error: "Those day(s) are in the past or a manager has blocked time off on them, so you can't request them off. Ask a manager." },
        { status: 409 },
      );
    }
    const { error } = await supabase.from("availability").insert(rows);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });

    // Notify managers of a new time-off request.
    if ((body.is_available ?? false) === false) {
      const who = profile.full_name ?? "An employee";
      const when =
        start === end
          ? fmtDate(start + "T12:00:00")
          : `${fmtDate(start + "T12:00:00")}–${fmtDate(end + "T12:00:00")}`;
      await notifyManagers({
        type: "time_off_request",
        title: "New time-off request",
        body: `${who} requested time off for ${when}.${body.note ? " Note: " + body.note : ""}`,
      }).catch(() => {});
    }
    return NextResponse.json({ ok: true, days: rows.length, group });
  }

  // Single preference insert (a calendar "Add Preference": unavailable/prefer,
  // optional time range, optional weekly repeat).
  // Block adding a preference for a past day.
  if (body.specific_date) {
    if (body.specific_date < todayEastern()) {
      return NextResponse.json(
        { error: "You can't change availability for a day that's passed." },
        { status: 409 },
      );
    }
  }
  // A weekly block repeats from the day it was added to until a date
  // (lib/repeatUntil.ts, migrations 48 and 64); a dated one carries neither.
  const weekly = body.weekday !== null && body.weekday !== undefined;
  let repeats: { repeat_from?: string; repeat_until?: string } = {};
  if (weekly) {
    const parsed = parseRepeatUntil(body.repeat_until, todayEastern());
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const from = parseRepeatFrom(body.repeat_from, parsed.value);
    if (!from.ok) return NextResponse.json({ error: from.error }, { status: 400 });
    repeats = { repeat_until: parsed.value, ...(from.value ? { repeat_from: from.value } : {}) };
  }
  const { data, error } = await supabase
    .from("availability")
    .insert({
      employee_id: employeeId,
      weekday: body.weekday ?? null,
      specific_date: body.specific_date ?? null,
      start_time: body.start_time ?? null,
      end_time: body.end_time ?? null,
      is_available: body.is_available ?? true,
      note: body.note ?? null,
      preference: ["available", "preferred", "unavailable"].includes(body.preference)
        ? body.preference
        : "available",
      status: body.status ?? (body.is_available === false ? "pending" : "approved"),
      ...repeats,
    })
    .select()
    .single();
  if (error) {
    if (missingRepeatColumn(error)) return NextResponse.json({ error: REPEAT_UNTIL_NOT_READY }, { status: 503 });
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  // The schedulers hear of it on their bell now and by email at 8pm
  // (lib/availabilityNotice.ts), unless a scheduler made the change for them.
  if (body.is_available !== false && !forSomeoneElse) {
    await queueAvailabilityChange(profile, blockChange(body));
  }
  return NextResponse.json({ availability: data });
}
