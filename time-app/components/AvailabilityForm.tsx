"use client";

// The popup that adds one availability block: can't work or prefers to work, a
// day or every week until a date. A person fills it in for themselves on My
// Availability (components/AvailabilityCalendar.tsx); a manager fills it in for
// someone on the schedule (components/ScheduleBoard.tsx), which passes `person`.

import { useState } from "react";
import Modal from "./Modal";
import type { Availability } from "@/lib/types";
import { weekdayOf } from "@/lib/coverage";
import { defaultRepeatUntil, parseRepeatFrom, parseRepeatUntil, shortDate } from "@/lib/repeatUntil";
import { shortWeekday } from "@/lib/scheduleWeek";

const FIELD =
  "bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-md px-2 py-1.5 text-slate-900 dark:text-slate-100";

export default function AvailabilityForm({
  date,
  today,
  person,
  onClose,
  onSaved,
}: {
  date: string;
  today: string;
  /** Whose availability this is, when it is not the signed-in person's own. */
  person?: { id: string; name: string };
  onClose: () => void;
  /** The saved row, and the request that saved it (to do it again after an undo). */
  onSaved: (saved: Availability, fields: Record<string, unknown>) => void;
}) {
  const [kind, setKind] = useState<"unavailable" | "preferred">("unavailable");
  const [allDay, setAllDay] = useState(false);
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("17:00");
  const [repeats, setRepeats] = useState(false);
  // The last date a weekly block repeats on (lib/repeatUntil.ts). Required
  // when it repeats; starts three months from `date`, its first day.
  const [until, setUntil] = useState(defaultRepeatUntil(date));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const dayText = shortDate(date);
  const weekdayText = shortWeekday(date);

  async function save() {
    // The server's own checks (lib/repeatUntil.ts), asked here first.
    if (repeats) {
      const end = parseRepeatUntil(until, today);
      const checked = end.ok ? parseRepeatFrom(date, end.value) : end;
      if (!checked.ok) {
        setErr(checked.error);
        return;
      }
    }
    setBusy(true);
    setErr(null);
    const fields: Record<string, unknown> = {
      ...(person ? { employee_id: person.id } : {}),
      is_available: true,
      preference: kind,
      start_time: allDay ? null : start + ":00",
      end_time: allDay ? null : end + ":00",
      note: note || null,
      status: "approved",
      ...(repeats ? { weekday: weekdayOf(date), repeat_from: date, repeat_until: until } : { specific_date: date }),
    };
    const res = await fetch("/api/availability", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fields),
    });
    const j = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setErr(j.error ?? "Save failed.");
      return;
    }
    onSaved(j.availability, fields);
  }

  return (
    <Modal onClose={onClose} className="max-w-md space-y-4">
      <h2 className="font-semibold text-slate-900 dark:text-slate-100">
        {person ? `Add availability for ${person.name}, ${dayText}` : `Add preference — ${dayText}`}
      </h2>

      <div className="flex gap-4 text-sm">
        <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
          <input type="radio" checked={kind === "unavailable"} onChange={() => setKind("unavailable")} /> {person ? "Can't work" : "I'm unavailable to work"}
        </label>
        <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
          <input type="radio" checked={kind === "preferred"} onChange={() => setKind("preferred")} /> {person ? "Prefers to work" : "I prefer to work"}
        </label>
      </div>

      <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
        <input type="checkbox" checked={allDay} onChange={(e) => setAllDay(e.target.checked)} /> All day
      </label>

      {!allDay && (
        <div className="flex items-center gap-2">
          <input type="time" value={start} onChange={(e) => setStart(e.target.value)} className={FIELD} />
          <span className="text-slate-500">–</span>
          <input type="time" value={end} onChange={(e) => setEnd(e.target.value)} className={FIELD} />
        </div>
      )}

      <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
        <input type="checkbox" checked={repeats} onChange={(e) => setRepeats(e.target.checked)} /> Repeats every {weekdayText}, starting {dayText}
      </label>

      {repeats && (
        <label className="flex flex-wrap items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
          Until
          <input type="date" required value={until} min={date} onChange={(e) => setUntil(e.target.value)} className={FIELD} />
          <span className="text-xs text-slate-500">the last {weekdayText} it applies</span>
        </label>
      )}

      <label className="block text-xs text-slate-600 dark:text-slate-400">Note
        <input value={note} onChange={(e) => setNote(e.target.value)} className={`mt-1 w-full ${FIELD}`} />
      </label>

      {err && <div className="text-sm text-rose-400">{err}</div>}
      <div className="flex justify-end gap-2">
        <button onClick={onClose} className="px-3 py-1.5 text-sm rounded-md border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800">Cancel</button>
        <button onClick={save} disabled={busy} className="px-3 py-1.5 text-sm rounded-md bg-emerald-500 text-slate-950 font-medium hover:bg-emerald-400 disabled:opacity-50">{busy ? "Saving…" : "Save"}</button>
      </div>
    </Modal>
  );
}
