"use client";

import { shortWeekday } from "@/lib/scheduleWeek";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import AvailabilityForm from "./AvailabilityForm";
import Modal from "./Modal";
import CheckWeekButton from "./CheckWeekButton";
import { fmtTime } from "@/lib/format";
import { nyInput, nyInputToIso } from "@/lib/coverage";
import { formatHours } from "@/lib/shiftChecks";
import {
  describeForSave,
  formatSpan,
  resolveDay,
  type AvailabilityMismatch,
  type AvailabilityRow,
} from "@/lib/availabilityCheck";
import { shortDate } from "@/lib/repeatUntil";
import { availabilityCell, type CellAvailability, type CellLine } from "@/lib/availabilityCell";
import { managerAssignsOnly } from "@/lib/managerAssigns";
import { alertName, displayName, displayNameOrId, firstName } from "@/lib/profileName";
import type { Availability, Profile, Shift, ShiftWithEmployee, Location, ShiftRequest, ShiftType, Annotation } from "@/lib/types";
import type { ScheduleLaborLoad } from "@/lib/controlBoard/scheduleLoad";
import ScheduleLaborLine from "./ScheduleLaborLine";
import { useUndo } from "./UndoProvider";
import { each, send } from "@/lib/undo";
import {
  eventBadgeText,
  eventBadges,
  eventDropdown,
  eventFieldLabel,
  eventKindOf,
  eventOptionLabel,
  eventSaveFields,
  eventsForPosition,
  eventsOnDate,
  fittingEvents,
  movedOffSavedEvent,
  shiftDate,
  type EventBadge,
  type EventPick,
  type ScheduleEvent,
} from "@/lib/scheduleEvents";

const TZ = "America/New_York";

// All week math is done on YYYY-MM-DD strings in the business timezone so the
// server (UTC) and the browser (Eastern) always agree on which day a shift is on.
function addDays(d: string, n: number) {
  const x = new Date(d + "T00:00:00Z");
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}
function nyDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ });
}
function dayLabel(dateStr: string) {
  return new Date(dateStr + "T12:00:00").toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}
// The popup's start and end are New York datetime-local values (nyInput,
// nyInputToIso), whatever time zone the browser is in: a manager scheduling
// from out of town types store time and the shift is saved as store time. The
// event rule reads instants. An unfinished value is passed through as it is,
// and the rule reads it as no date.
function inputInstant(value: string): string {
  return nyInputToIso(value) ?? value;
}

type Draft = {
  id?: number;
  employee_id: string;
  location_id: string;
  starts_at: string;
  ends_at: string;
  position: string;
  notes: string;
  /** The event the shift is linked to as stored. Null on a new shift. */
  deal_id: number | null;
  /** The New York date the shift is saved on. Null on a new shift. */
  saved_date: string | null;
  /** May the event dropdown choose the one event that fits (lib/scheduleEvents.ts)? Set by how the popup was opened. */
  preselect_event: boolean;
};

// What Undo and Redo send to put a shift back as it was. The person was
// already asked about a long shift or a gap in availability when it was first
// saved, so the steps do not ask again.
type ShiftFields = Pick<Shift, "employee_id" | "location_id" | "starts_at" | "ends_at" | "position" | "notes"> & { deal_id: number | null };
const ALREADY_CONFIRMED = { confirmLong: true, confirmAvailability: true };
function fieldsOf(s: Pick<Shift, keyof Omit<ShiftFields, "deal_id">> & { deal_id?: number | null }): ShiftFields {
  return {
    employee_id: s.employee_id ?? null,
    location_id: s.location_id ?? null,
    starts_at: s.starts_at,
    ends_at: s.ends_at,
    position: s.position ?? null,
    notes: s.notes ?? null,
    deal_id: s.deal_id ?? null,
  };
}
// A PATCH back to `to` from `from`: the event is sent only when it differs,
// as the popup does (lib/scheduleEvents.ts eventSaveFields).
function patchTo(to: ShiftFields, from: ShiftFields) {
  const { deal_id, ...rest } = to;
  return { ...rest, ...ALREADY_CONFIRMED, ...(deal_id !== from.deal_id ? { deal_id } : {}) };
}

type DropReq = ShiftRequest & { profiles?: Pick<Profile, "id" | "full_name"> };

export default function ScheduleBoard({
  isManager,
  weekStart,
  shifts,
  employees,
  inactiveEmployees = [],
  locations,
  dropRequests,
  shiftTypes,
  availability = [],
  annotations = [],
  labor = null,
  weekEvents = [],
  linkedEvents = [],
  today,
  eventNames = {},
}: {
  isManager: boolean;
  weekStart: string; // YYYY-MM-DD (Monday: weeks run Monday to Sunday, lib/scheduleWeek.ts)
  shifts: ShiftWithEmployee[];
  employees: Profile[];
  /** Manager view: people no longer on the schedule who still have a shift this week. Each gets a flagged row so no shift is ever hidden (lib/inactiveShifts.ts). */
  inactiveEmployees?: Profile[];
  locations: Location[];
  dropRequests: DropReq[];
  shiftTypes: ShiftType[];
  /** Dated rows for the week (padded a day) plus everyone's weekly rows. */
  availability?: AvailabilityRow[];
  annotations?: Annotation[];
  /** Manager view: the week against the labor target (bj-finance #695). */
  labor?: ScheduleLaborLoad | null;
  /** Manager view: the events this week, finished ones included. Null when they could not be read. */
  weekEvents?: ScheduleEvent[] | null;
  /** Manager view: the deals this week's shifts are linked to, at any stage. */
  linkedEvents?: ScheduleEvent[] | null;
  /** Everyone: the name of each linked shift's event, by deal id. */
  eventNames?: Record<number, string>;
  /** New York's date as the server saw it: how far back a finished event still badges a shift. */
  today: string;
}) {
  const colorByType = new Map(shiftTypes.map((t) => [t.name, t.color]));

  function fmtT(t: string | null) {
    if (!t) return "any";
    const [h, m] = t.split(":");
    const hr = Number(h);
    const ap = hr >= 12 ? "p" : "a";
    const h12 = hr % 12 === 0 ? 12 : hr % 12;
    return m === "00" ? `${h12}${ap}` : `${h12}:${m}${ap}`;
  }
  const router = useRouter();
  const { record } = useUndo();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copying, setCopying] = useState(false);
  const [copyMsg, setCopyMsg] = useState<string | null>(null);
  const [claimingId, setClaimingId] = useState<number | null>(null);
  const [actingReq, setActingReq] = useState<number | null>(null);
  const [droppingId, setDroppingId] = useState<number | null>(null);
  const [ackingId, setAckingId] = useState<number | null>(null);
  const [howMany, setHowMany] = useState(1);
  const [annDraft, setAnnDraft] = useState<null | { title: string; message: string; start_date: string; end_date: string; color: string; business_closed: boolean; no_time_off: boolean; announcement: boolean }>(null);
  // Hours of a shift the manager is saving that is long enough to query.
  const [longSave, setLongSave] = useState<number | null>(null);
  // The availability warning for the shift being saved. `key` pins it to the
  // person and times it was raised for: change either and it must be asked
  // again, so "Save anyway" can never wave through a different assignment.
  const [availSave, setAvailSave] = useState<
    | null
    | { key: string; kind: "mismatch"; mismatch: AvailabilityMismatch }
    | { key: string; kind: "unavailable" }
  >(null);
  // The event dropdown. eventPick is the manager's own choice, null
  // until they touch it (lib/scheduleEvents.ts selectedEventId works out what
  // it shows until then). A date outside the week on screen is fetched.
  const [eventPick, setEventPick] = useState<EventPick>(null);
  const [otherDayEvents, setOtherDayEvents] = useState<Record<string, ScheduleEvent[] | "loading" | "failed">>({});
  const [eventListOpen, setEventListOpen] = useState(false);
  // Whose availability a manager is adding, and for which day.
  const [availAdd, setAvailAdd] = useState<{ employeeId: string; date: string } | null>(null);
  const draftKey = (d: Draft | null) => (d ? `${d.employee_id}|${d.starts_at}|${d.ends_at}` : "");
  const availConfirmed = availSave !== null && availSave.key === draftKey(draft);

  async function saveAnnotation() {
    if (!annDraft) return;
    setBusy(true);
    const res = await fetch("/api/annotations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(annDraft),
    });
    setBusy(false);
    if (res.ok) {
      const made = ((await res.json().catch(() => ({}))) as { annotation?: Annotation }).annotation;
      if (made?.id) {
        const fields = { ...annDraft };
        let id = made.id;
        record({
          label: `Added note "${fields.title}"`,
          undo: async () => { await send(`/api/annotations/${id}`, "DELETE"); },
          redo: async () => { id = (await send<{ annotation: Annotation }>("/api/annotations", "POST", fields)).annotation.id; },
        });
      }
      setAnnDraft(null);
      router.refresh();
    }
  }
  async function deleteAnnotation(a: Annotation) {
    const res = await fetch(`/api/annotations/${a.id}`, { method: "DELETE" });
    if (res.ok) {
      const fields = {
        title: a.title, message: a.message ?? "", start_date: a.start_date, end_date: a.end_date, color: a.color,
        business_closed: a.business_closed, no_time_off: a.no_time_off, announcement: a.announcement,
      };
      let id = a.id;
      record({
        label: `Removed note "${a.title}"`,
        undo: async () => { id = (await send<{ annotation: Annotation }>("/api/annotations", "POST", fields)).annotation.id; },
        redo: async () => { await send(`/api/annotations/${id}`, "DELETE"); },
      });
    }
    router.refresh();
  }

  // Availability a manager added for someone, as an undo step.
  function availabilityAdded(name: string, date: string, saved: Availability, fields: Record<string, unknown>) {
    const when = saved.specific_date ? shortDate(saved.specific_date) : `every ${shortWeekday(date)}`;
    let id = saved.id;
    record({
      label: `Added availability for ${name}, ${when}`,
      undo: async () => { await send(`/api/availability/${id}`, "DELETE"); },
      redo: async () => { id = (await send<{ availability: Availability }>("/api/availability", "POST", fields)).availability.id; },
    });
    setAvailAdd(null);
    router.refresh();
  }

  // "Donte's shift, Tue Nov 17" / "open shift, Tue Nov 17": how the undo bar names a shift.
  function shiftLabel(employeeId: string | null | undefined, startsAt: string) {
    const who = employeeId ? `${firstName(everyone.find((e) => e.id === employeeId)?.full_name) ?? "someone"}'s shift` : "open shift";
    const day = new Date(startsAt).toLocaleDateString("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric" });
    return `${who}, ${day}`;
  }

  const OT_THRESHOLD = 40; // hours per week before overtime

  const dates = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const everyone = [...employees, ...inactiveEmployees];
  const rateById = new Map(everyone.map((e) => [e.id, e.hourly_rate ?? 0]));
  const nameById = new Map(everyone.map((e) => [e.id, displayNameOrId(e.full_name, e.id)]));
  // Split pending requests by type so drop and pickup can render in their
  // own sections. `dropRequests` prop still carries both (schedule/page.tsx
  // pulls the full pending set); we partition here.
  const dropOnly = dropRequests.filter((r) => (r.type ?? "drop") === "drop");
  const pickupOnly = dropRequests.filter((r) => r.type === "pickup");
  const myPendingDrops = new Set(dropOnly.map((r) => r.shift_id));
  const myPendingPickups = new Set(pickupOnly.map((r) => r.shift_id));

  // The shift in the popup against that day's events for its position. Null when
  // its position takes no event or its start is not a real time yet.
  const draftDate = draft && eventKindOf(draft.position) !== null ? shiftDate(inputInstant(draft.starts_at)) : null;
  const draftDayEvents: ScheduleEvent[] | "loading" | "failed" | null =
    draftDate === null
      ? null
      : dates.includes(draftDate)
        ? (weekEvents === null ? "failed" : eventsOnDate(weekEvents, draftDate))
        : (otherDayEvents[draftDate] ?? "loading");
  const draftEvents = draft && Array.isArray(draftDayEvents) ? eventsForPosition(draft.position, draftDayEvents) : draftDayEvents;
  const outsideWeekDate = draftDate !== null && !dates.includes(draftDate) ? draftDate : null;
  useEffect(() => {
    if (outsideWeekDate === null) return;
    let stale = false;
    setOtherDayEvents((known) => (known[outsideWeekDate] ? known : { ...known, [outsideWeekDate]: "loading" }));
    fetch(`/api/schedule/events?date=${outsideWeekDate}`, { cache: "no-store" })
      .then(async (res) => {
        const j = await res.json().catch(() => ({}));
        if (stale) return;
        setOtherDayEvents((known) => ({ ...known, [outsideWeekDate]: res.ok ? eventsOnDate(j.events ?? [], outsideWeekDate) : "failed" }));
      })
      .catch(() => {
        if (!stale) setOtherDayEvents((known) => ({ ...known, [outsideWeekDate]: "failed" }));
      });
    return () => {
      stale = true;
    };
  }, [outsideWeekDate]);
  const draftCurrentEvent = draft?.deal_id != null ? linkedEvents?.find((e) => e.id === draft.deal_id) ?? null : null;
  const draftFitting =
    draft && Array.isArray(draftEvents) ? fittingEvents({ starts_at: inputInstant(draft.starts_at), ends_at: inputInstant(draft.ends_at) }, draftEvents) : [];
  const draftDropdown =
    draft && draftDate !== null && Array.isArray(draftEvents) && linkedEvents !== null
      ? eventDropdown({
          pick: eventPick,
          currentDealId: draft.deal_id,
          currentEvent: draftCurrentEvent,
          savedDate: draft.saved_date,
          date: draftDate,
          onDate: draftEvents,
          fitting: draftFitting,
          preselect: draft.preselect_event,
        })
      : null;
  const draftEventId = draftDropdown?.selected;

  async function ack(id: number) {
    setAckingId(id);
    setCopyMsg(null);
    const res = await fetch(`/api/shifts/${id}/ack`, { method: "POST" });
    setAckingId(null);
    if (!res.ok) {
      setCopyMsg((await res.json().catch(() => ({}))).error ?? "Could not confirm.");
      return;
    }
    router.refresh();
  }

  function shiftHours(s: ShiftWithEmployee) {
    return Math.max(0, (new Date(s.ends_at).getTime() - new Date(s.starts_at).getTime()) / 3600000);
  }
  // Only shifts that actually fall in the 7 visible days (the query pads a day
  // on each side, so don't count those toward the week's totals).
  const dateSet = new Set(dates);
  const weekShifts = shifts.filter((s) => dateSet.has(nyDate(s.starts_at)));
  // Employees: count only shifts assigned to them (ignore open shifts they could
  // pick up). Managers: count all assigned coverage.
  const countedShifts = isManager ? weekShifts : weekShifts.filter((s) => s.employee_id);
  const weekHours = countedShifts.reduce((sum, s) => sum + shiftHours(s), 0);
  // Manager only: shifts that look like they are for an event and have none. Worked out fresh from what this page loaded; nothing is written.
  const badges = isManager && weekEvents ? eventBadges(weekShifts, weekEvents, today) : new Map<number, EventBadge>();
  const badgedShifts = weekShifts.filter((s) => badges.has(s.id));
  const weekCost = isManager
    ? weekShifts.reduce((sum, s) => sum + shiftHours(s) * (s.employee_id ? rateById.get(s.employee_id) ?? 0 : 0), 0)
    : 0;

  async function requestDrop(id: number) {
    setDroppingId(id);
    setCopyMsg(null);
    const res = await fetch(`/api/shifts/${id}/drop`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    setDroppingId(null);
    if (!res.ok) {
      setCopyMsg((await res.json().catch(() => ({}))).error ?? "Could not request drop.");
      return;
    }
    setCopyMsg("Drop requested. A manager will review it.");
    router.refresh();
  }

  async function decideReq(id: number, status: "approved" | "denied") {
    setActingReq(id);
    await fetch(`/api/shift-requests/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    setActingReq(null);
    router.refresh();
  }

  async function claim(id: number) {
    setClaimingId(id);
    setCopyMsg(null);
    const res = await fetch(`/api/shifts/${id}/claim`, { method: "POST" });
    setClaimingId(null);
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      setCopyMsg(j.error ?? "Could not pick up that shift.");
      return;
    }
    setCopyMsg("Shift added to your schedule.");
    router.refresh();
  }

  // Employee-side pickup request. Creates a pending shift_requests row of
  // type='pickup'; a manager approves via the same PATCH endpoint that
  // handles drop requests. Direct self-pickup is disabled for employees
  // per Alina 2026-08-27.
  async function requestPickup(id: number) {
    setClaimingId(id);
    setCopyMsg(null);
    const res = await fetch(`/api/shifts/${id}/request-pickup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    setClaimingId(null);
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      setCopyMsg(j.error ?? "Could not request that shift.");
      return;
    }
    setCopyMsg("Pickup requested. A manager will review it.");
    router.refresh();
  }

  async function autoFill() {
    setCopying(true);
    setCopyMsg(null);
    const res = await fetch("/api/schedule/auto-fill", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ weekStart }),
    });
    setCopying(false);
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      setCopyMsg(j.error ?? "Auto-fill failed.");
      return;
    }
    const picked = (j.picked ?? []) as { id: number; employee_id: string }[];
    if (picked.length) {
      record({
        label: `Auto-filled ${picked.length} open shift${picked.length === 1 ? "" : "s"}`,
        undo: () => each(picked, (p) => send(`/api/shifts/${p.id}`, "PATCH", { employee_id: null })),
        redo: () => each(picked, (p) => send(`/api/shifts/${p.id}`, "PATCH", { employee_id: p.employee_id, confirmAvailability: true, confirmLong: true })),
      });
    }
    setCopyMsg(
      j.assigned
        ? `Auto-assigned ${j.assigned} open shift${j.assigned === 1 ? "" : "s"}${j.left ? `, ${j.left} left open (no one available).` : "."}`
        : "No open shifts could be filled (check availability and time off).",
    );
    router.refresh();
  }

  async function copyLastWeek() {
    setCopying(true);
    setCopyMsg(null);
    const res = await fetch("/api/shifts/copy-week", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ weekStart }),
    });
    setCopying(false);
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      setCopyMsg(j.error ?? "Copy failed.");
      return;
    }
    let ids = (j.ids ?? []) as number[];
    if (ids.length) {
      const target = weekStart;
      record({
        label: `Copied ${ids.length} shift${ids.length === 1 ? "" : "s"} from last week`,
        undo: () => each(ids, (id) => send(`/api/shifts/${id}`, "DELETE")),
        redo: async () => { ids = (await send<{ ids: number[] }>("/api/shifts/copy-week", "POST", { weekStart: target })).ids ?? []; },
      });
    }
    setCopyMsg(j.copied ? `Copied ${j.copied} shifts from last week. Undo is at the bottom of the screen.` : "No shifts found last week.");
    router.refresh();
  }

  function shiftsForDay(dateStr: string) {
    return shifts.filter((s) => nyDate(s.starts_at) === dateStr);
  }

  function gotoWeek(deltaDays: number) {
    router.push(`/schedule?week=${addDays(weekStart, deltaDays)}`);
  }

  function newShift(dateStr: string, employeeId?: string) {
    setErr(null);
    setLongSave(null);
    setAvailSave(null);
    setHowMany(1);
    setEventPick(null);
    setOtherDayEvents({});
    setDraft({
      employee_id: employeeId ?? employees[0]?.id ?? "",
      location_id: String(locations.find((l) => l.is_default)?.id ?? locations[0]?.id ?? ""),
      starts_at: `${dateStr}T09:00`,
      ends_at: `${dateStr}T17:00`,
      position: "",
      notes: "",
      deal_id: null,
      saved_date: null,
      preselect_event: true,
    });
  }

  // fromBadge: opened from a shift's badge or the "Events to choose" list, to choose its event.
  function editShift(s: ShiftWithEmployee, fromBadge = false) {
    setErr(null);
    setLongSave(null);
    setAvailSave(null);
    setEventPick(null);
    setOtherDayEvents({});
    setEventListOpen(false);
    setDraft({
      id: s.id,
      employee_id: s.employee_id ?? "",
      location_id: String(s.location_id ?? ""),
      starts_at: nyInput(s.starts_at),
      ends_at: nyInput(s.ends_at),
      position: s.position ?? "",
      notes: s.notes ?? "",
      deal_id: s.deal_id ?? null,
      saved_date: shiftDate(s.starts_at),
      preselect_event: fromBadge,
    });
  }

  // confirmLong: the manager has seen how long this shift is and meant it. The
  // server refuses a 15+ hour shift without it.
  // confirmAvailability: the manager has seen that the person's availability
  // does not cover this shift (or could not be read) and is assigning anyway.
  async function save(confirmLong = false, confirmAvailability = false) {
    if (!draft) return;
    const startIso = nyInputToIso(draft.starts_at);
    const endIso = nyInputToIso(draft.ends_at);
    if (!startIso || !endIso) {
      setErr("Pick a valid start and end time.");
      return;
    }
    if (endIso <= startIso) {
      setErr("End time must be after the start time.");
      return;
    }
    setBusy(true);
    setErr(null);
    if (!confirmLong) setLongSave(null);
    try {
      const payload = {
        employee_id: draft.employee_id || null,
        location_id: draft.location_id ? Number(draft.location_id) : null,
        starts_at: startIso,
        ends_at: endIso,
        position: draft.position || null,
        notes: draft.notes || null,
        confirmLong,
        confirmAvailability,
        ...eventSaveFields(draftEventId, draft.deal_id),
      };
      // Open shifts can be created in bulk (How Many).
      const count = !draft.id && !draft.employee_id ? Math.max(1, Math.min(20, howMany)) : 1;
      const url = draft.id ? `/api/shifts/${draft.id}` : "/api/shifts";
      const saved: Shift[] = [];
      for (let i = 0; i < count; i++) {
        const res = await fetch(url, {
          method: draft.id ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) {
          const j = await res.json().catch(() => ({}));
          if (res.status === 409 && j.error === "long_shift") {
            setLongSave(typeof j.hours === "number" ? j.hours : 0);
            return;
          }
          if (res.status === 409 && j.error === "availability_mismatch" && j.mismatch) {
            setAvailSave({ key: draftKey(draft), kind: "mismatch", mismatch: j.mismatch });
            return;
          }
          if (res.status === 503 && j.error === "availability_unavailable") {
            setAvailSave({ key: draftKey(draft), kind: "unavailable" });
            return;
          }
          setErr(j.error ?? `Save failed (${res.status}).`);
          return;
        }
        const j = await res.json().catch(() => ({}));
        if (j.shift) saved.push(j.shift as Shift);
      }
      recordSave(draft.id ?? null, saved, count);
      setDraft(null);
      setLongSave(null);
      setAvailSave(null);
      router.refresh();
    } catch (e) {
      setErr((e as Error)?.message ?? "Network error.");
    } finally {
      setBusy(false);
    }
  }

  // The popup's save, as an undo step. An edit goes back to the shift as the
  // page loaded it; new shifts are deleted again.
  function recordSave(editedId: number | null, saved: Shift[], count: number) {
    if (saved.length === 0) return;
    if (editedId !== null) {
      const loaded = shifts.find((x) => x.id === editedId);
      if (!loaded) return;
      const before = fieldsOf(loaded);
      const after = fieldsOf(saved[0]);
      record({
        label: `Changed ${shiftLabel(before.employee_id, before.starts_at)}`,
        undo: async () => { await send(`/api/shifts/${editedId}`, "PATCH", patchTo(before, after)); },
        redo: async () => { await send(`/api/shifts/${editedId}`, "PATCH", patchTo(after, before)); },
      });
      return;
    }
    const made = fieldsOf(saved[0]);
    let ids = saved.map((x) => x.id);
    record({
      label: count > 1 ? `Added ${count} open shifts, ${shiftLabel(null, made.starts_at).replace("open shift, ", "")}` : `Added ${shiftLabel(made.employee_id, made.starts_at)}`,
      undo: async () => {
        await each([...ids], async (id) => {
          await send(`/api/shifts/${id}`, "DELETE");
          ids = ids.filter((x) => x !== id);
        });
      },
      // Picks up where a failed redo stopped, so a retry never makes extras.
      redo: async () => {
        while (ids.length < count) ids.push((await send<{ shift: Shift }>("/api/shifts", "POST", { ...made, ...ALREADY_CONFIRMED })).shift.id);
      },
    });
  }

  async function remove() {
    if (!draft?.id) return;
    setBusy(true);
    setErr(null);
    const res = await fetch(`/api/shifts/${draft.id}`, { method: "DELETE" });
    setBusy(false);
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      setErr(j.error ?? `Delete failed (${res.status}).`);
      return;
    }
    if (j.shift) {
      const gone = fieldsOf(j.shift as Shift);
      // Undo puts it back with a new id; Redo deletes that one.
      let id: number = j.shift.id;
      record({
        label: `Deleted ${shiftLabel(gone.employee_id, gone.starts_at)}`,
        undo: async () => {
          id = (await send<{ shift: Shift }>("/api/shifts", "POST", { ...gone, ...ALREADY_CONFIRMED, restores: id })).shift.id;
        },
        redo: async () => { await send(`/api/shifts/${id}`, "DELETE"); },
      });
    }
    setDraft(null);
    router.refresh();
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <h1 className="text-lg font-semibold text-slate-900 dark:text-slate-100">Schedule</h1>
        <div className="flex flex-wrap items-center gap-2">
          <CheckWeekButton isManager={isManager} weekStart={weekStart} />
          {badgedShifts.length > 0 && (
            <button onClick={() => setEventListOpen(true)} className="px-2.5 py-1 text-sm rounded-md border border-amber-400 dark:border-amber-600 text-amber-800 dark:text-amber-200 bg-amber-50 dark:bg-amber-950/30 hover:bg-amber-100 dark:hover:bg-amber-950/60">
              Events to choose ({badgedShifts.length})
            </button>
          )}
          {isManager && (
            <>
              <button onClick={autoFill} disabled={copying} className="px-2.5 py-1 text-sm rounded-md bg-sky-600 text-white hover:bg-sky-500 disabled:opacity-50">
                {copying ? "Working…" : "Auto-fill"}
              </button>
              <button onClick={copyLastWeek} disabled={copying} className="px-2.5 py-1 text-sm rounded-md border border-slate-400 dark:border-slate-600 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50">
                {copying ? "…" : "Copy last week"}
              </button>
              <button onClick={() => setAnnDraft({ title: "", message: "", start_date: dates[0], end_date: dates[0], color: "#0ea5e9", business_closed: false, no_time_off: false, announcement: false })} className="px-2.5 py-1 text-sm rounded-md border border-slate-400 dark:border-slate-600 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800">
                + Annotation
              </button>
            </>
          )}
          <button onClick={() => gotoWeek(-7)} className="px-2.5 py-1 text-sm rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">‹ Prev</button>
          <button onClick={() => router.push("/schedule")} className="px-2.5 py-1 text-sm rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">This week</button>
          <button onClick={() => gotoWeek(7)} className="px-2.5 py-1 text-sm rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800">Next ›</button>
        </div>
      </div>
      {copyMsg && <div className="text-sm text-emerald-400 mb-3">{copyMsg}</div>}

      {/* Annotations */}
      {annotations.length > 0 && (
        <div className="space-y-2 mb-3">
          {annotations.map((a) => (
            <div key={a.id} style={{ borderLeft: `4px solid ${a.color}` }} className="rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 px-3 py-2 flex items-start justify-between gap-3">
              <div>
                <div className="text-sm font-medium text-slate-800 dark:text-slate-200">
                  {a.title}
                  {a.business_closed && <span className="ml-2 text-xs text-rose-500">Closed</span>}
                  {a.no_time_off && <span className="ml-2 text-xs text-amber-500">No time off</span>}
                  {a.announcement && <span className="ml-2 text-xs text-sky-500">Announcement</span>}
                </div>
                {a.message && <div className="text-xs text-slate-500 mt-0.5">{a.message}</div>}
                <div className="text-[11px] text-slate-400 mt-0.5">{dayLabel(a.start_date)}{a.end_date !== a.start_date ? ` – ${dayLabel(a.end_date)}` : ""}</div>
              </div>
              {isManager && <button onClick={() => deleteAnnotation(a)} className="text-xs text-slate-500 hover:text-rose-400 shrink-0">Remove</button>}
            </div>
          ))}
        </div>
      )}

      {/* Week totals: managers see them against the labor target. */}
      {isManager && labor ? (
        <ScheduleLaborLine load={labor} />
      ) : (
      <div className="mb-3 text-sm text-slate-600 dark:text-slate-400">
        {weekHours.toFixed(1)} scheduled hours this week
        {isManager && weekCost > 0 && (
          <span> · projected labor ${weekCost.toFixed(0)}</span>
        )}
      </div>
      )}

      {/* Manager: hours by person, with overtime flagged */}
      {isManager && (() => {
        const byEmp = new Map<string, number>();
        for (const s of weekShifts) {
          if (!s.employee_id) continue;
          byEmp.set(s.employee_id, (byEmp.get(s.employee_id) ?? 0) + shiftHours(s));
        }
        const rows = Array.from(byEmp.entries()).sort((a, b) => b[1] - a[1]);
        const anyOT = rows.some(([, h]) => h > OT_THRESHOLD);
        if (rows.length === 0) return null;
        return (
          <div className={`rounded-lg p-4 mb-4 border ${anyOT ? "border-amber-700 bg-amber-950/20" : "border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900"}`}>
            <div className="text-sm font-medium text-slate-700 dark:text-slate-300 mb-2">
              Hours by person{anyOT && <span className="text-amber-400"> · overtime ahead</span>}
            </div>
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              {rows.map(([id, h]) => {
                const ot = h > OT_THRESHOLD;
                return (
                  <span key={id} className="text-sm">
                    <span className="text-slate-700 dark:text-slate-300">{nameById.get(id) ?? "—"}</span>{" "}
                    <span className={ot ? "text-amber-400 font-medium" : "text-slate-600 dark:text-slate-400"}>
                      {h.toFixed(1)}h{ot ? ` (OT +${(h - OT_THRESHOLD).toFixed(1)})` : ""}
                    </span>
                  </span>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* Manager: pending pickup requests (employees asking to be added
          to an open shift). Approve = assign employee. Deny = leave open. */}
      {isManager && pickupOnly.length > 0 && (
        <div className="bg-sky-50 dark:bg-slate-900 border border-sky-200 dark:border-sky-900 rounded-lg p-4 mb-4">
          <div className="text-sm font-medium text-sky-700 dark:text-sky-300 mb-2">
            Pickup requests ({pickupOnly.length})
          </div>
          <div className="space-y-2">
            {pickupOnly.map((r) => {
              const s = shifts.find((x) => x.id === r.shift_id);
              return (
                <div key={r.id} className="flex items-center justify-between gap-3 text-sm border-b border-slate-200 dark:border-slate-800 pb-2 last:border-0">
                  <span className="text-slate-800 dark:text-slate-200">
                    {alertName(r.profiles?.full_name)} wants to pick up{" "}
                    {s ? `${dayLabel(nyDate(s.starts_at))} ${fmtTime(s.starts_at)}–${fmtTime(s.ends_at)}` : "a shift"}
                    {r.note ? ` · ${r.note}` : ""}
                  </span>
                  <span className="flex gap-2 shrink-0">
                    <button onClick={() => decideReq(r.id, "approved")} disabled={actingReq === r.id} className="text-xs px-2 py-1 rounded-md bg-emerald-500 text-slate-950 font-medium hover:bg-emerald-400 disabled:opacity-50">Approve</button>
                    <button onClick={() => decideReq(r.id, "denied")} disabled={actingReq === r.id} className="text-xs px-2 py-1 rounded-md border border-rose-300 text-rose-600 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-950">Deny</button>
                  </span>
                </div>
              );
            })}
          </div>
          <p className="text-xs text-slate-500 mt-2">Approving assigns the shift to the requester.</p>
        </div>
      )}

      {/* Manager: pending drop requests */}
      {isManager && dropOnly.length > 0 && (
        <div className="bg-amber-50 dark:bg-slate-900 border border-amber-200 dark:border-amber-900 rounded-lg p-4 mb-4">
          <div className="text-sm font-medium text-amber-700 dark:text-amber-300 mb-2">
            Drop requests ({dropOnly.length})
          </div>
          <div className="space-y-2">
            {dropOnly.map((r) => {
              const s = shifts.find((x) => x.id === r.shift_id);
              return (
                <div key={r.id} className="flex items-center justify-between gap-3 text-sm border-b border-slate-200 dark:border-slate-800 pb-2 last:border-0">
                  <span className="text-slate-800 dark:text-slate-200">
                    {alertName(r.profiles?.full_name)} wants to drop{" "}
                    {s ? `${dayLabel(nyDate(s.starts_at))} ${fmtTime(s.starts_at)}–${fmtTime(s.ends_at)}` : "a shift"}
                    {r.note ? ` · ${r.note}` : ""}
                  </span>
                  <span className="flex gap-2 shrink-0">
                    <button onClick={() => decideReq(r.id, "approved")} disabled={actingReq === r.id} className="text-xs px-2 py-1 rounded-md bg-emerald-500 text-slate-950 font-medium hover:bg-emerald-400 disabled:opacity-50">Approve</button>
                    <button onClick={() => decideReq(r.id, "denied")} disabled={actingReq === r.id} className="text-xs px-2 py-1 rounded-md border border-rose-300 text-rose-600 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-950">Deny</button>
                  </span>
                </div>
              );
            })}
          </div>
          <p className="text-xs text-slate-500 mt-2">Approving releases the shift back to open so others can pick it up.</p>
        </div>
      )}

      {isManager && (
        <ManagerMatrix
          dates={dates}
          employees={employees}
          inactiveEmployees={inactiveEmployees}
          shiftsForDay={shiftsForDay}
          shiftHours={shiftHours}
          colorByType={colorByType}
          editShift={editShift}
          newShift={newShift}
          fmtTime={fmtTime}
          dayLabel={dayLabel}
          availability={availability}
          addAvailability={(employeeId, date) => setAvailAdd({ employeeId, date })}
          today={today}
          badges={badges}
          eventNames={eventNames}
        />
      )}

      {!isManager && (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3">
        {dates.map((dateStr, i) => (
          <div key={i} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-3 min-h-[120px]">
            <div className="flex items-center justify-between mb-2">
              <div className="text-xs font-medium text-slate-600 dark:text-slate-400">
                {shortWeekday(dateStr)} {dayLabel(dateStr)}
                {(() => {
                  const h = shiftsForDay(dateStr).reduce((sum, s) => sum + shiftHours(s), 0);
                  return h > 0 ? <span className="text-slate-600"> · {h.toFixed(1)}h</span> : null;
                })()}
              </div>
              {isManager && (
                <button onClick={() => newShift(dateStr)} className="text-slate-600 dark:text-slate-400 hover:text-emerald-400 text-lg leading-none">+</button>
              )}
            </div>
            <div className="space-y-2">
              {shiftsForDay(dateStr).map((s) => (
                <div
                  key={s.id}
                  onClick={() => isManager && editShift(s)}
                  style={s.position && colorByType.get(s.position) ? { borderLeft: `4px solid ${colorByType.get(s.position)}` } : undefined}
                  className={`rounded-md px-2 py-1.5 text-xs border ${
                    isManager ? "cursor-pointer" : ""
                  } bg-slate-100 dark:bg-slate-800/70 border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200`}
                >
                  <div className="font-medium">{fmtTime(s.starts_at)}–{fmtTime(s.ends_at)}</div>
                  {isManager ? (
                    <div className={s.employee_id ? "text-slate-600 dark:text-slate-400" : "text-amber-400"}>
                      {s.employee_id ? displayName(s.profiles?.full_name) : "Open shift"}
                    </div>
                  ) : (
                    !s.employee_id && <div className="text-amber-400">Open shift</div>
                  )}
                  {s.position && (
                    <div className="flex items-center gap-1 text-slate-600 dark:text-slate-400">
                      <span className="inline-block w-2 h-2 rounded-full" style={{ background: colorByType.get(s.position) ?? "#64748b" }} />
                      {s.position}
                    </div>
                  )}
                  <EventName shift={s} names={eventNames} />
                  {s.notes && <div className="text-slate-600 dark:text-slate-400 italic mt-0.5">{s.notes}</div>}
                  {isManager && s.employee_id && (
                    <div className={s.acknowledged_at ? "text-emerald-400 mt-0.5" : "text-slate-500 mt-0.5"}>
                      {s.acknowledged_at ? "✓ confirmed" : "awaiting confirm"}
                    </div>
                  )}
                  {!isManager && !s.employee_id && (
                    managerAssignsOnly(s) ? (
                      <div className="mt-2 text-slate-600 dark:text-slate-400" title="A manager adds people to catering shifts">Manager assigns</div>
                    ) : myPendingPickups.has(s.id) ? (
                      <div className="mt-2 text-amber-400">Pickup requested</div>
                    ) : (
                      <button
                        onClick={() => requestPickup(s.id)}
                        disabled={claimingId === s.id}
                        className="mt-2 w-full rounded-md bg-emerald-500 text-slate-950 font-medium py-1 hover:bg-emerald-400 disabled:opacity-50"
                        title="Ask a manager to add you to this shift"
                      >
                        {claimingId === s.id ? "Requesting…" : "Request pickup"}
                      </button>
                    )
                  )}
                  {!isManager && s.employee_id && (
                    <>
                      {s.acknowledged_at ? (
                        <div className="mt-2 text-emerald-400">✓ Confirmed</div>
                      ) : (
                        <button
                          onClick={() => ack(s.id)}
                          disabled={ackingId === s.id}
                          className="mt-2 w-full rounded-md bg-emerald-500 text-slate-950 font-medium py-1 hover:bg-emerald-400 disabled:opacity-50"
                        >
                          {ackingId === s.id ? "Confirming…" : "Confirm"}
                        </button>
                      )}
                      {myPendingDrops.has(s.id) ? (
                        <div className="mt-2 text-amber-400">Drop requested</div>
                      ) : (
                        <button
                          onClick={() => requestDrop(s.id)}
                          disabled={droppingId === s.id}
                          className="mt-1 w-full rounded-md border border-slate-400 dark:border-slate-600 text-slate-800 dark:text-slate-200 py-1 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                        >
                          {droppingId === s.id ? "Requesting…" : "Drop shift"}
                        </button>
                      )}
                    </>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      )}

      {annDraft && (
        <Modal onClose={() => setAnnDraft(null)} className="max-w-md space-y-3">
          <h2 className="font-semibold text-slate-900 dark:text-slate-100">Add annotation</h2>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs text-slate-600 dark:text-slate-400">Start date
              <input type="date" value={annDraft.start_date} onChange={(e) => setAnnDraft({ ...annDraft, start_date: e.target.value })} className="mt-1 w-full min-w-0 bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-md px-2 py-2 text-slate-900 dark:text-slate-100" />
            </label>
            <label className="block text-xs text-slate-600 dark:text-slate-400">End date
              <input type="date" value={annDraft.end_date} min={annDraft.start_date} onChange={(e) => setAnnDraft({ ...annDraft, end_date: e.target.value })} className="mt-1 w-full min-w-0 bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-md px-2 py-2 text-slate-900 dark:text-slate-100" />
            </label>
          </div>
          <label className="block text-xs text-slate-600 dark:text-slate-400">Title
            <input value={annDraft.title} onChange={(e) => setAnnDraft({ ...annDraft, title: e.target.value })} placeholder="Closed for July 4th, Big event…" className="mt-1 w-full bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-md px-2 py-2 text-slate-900 dark:text-slate-100" />
          </label>
          <label className="block text-xs text-slate-600 dark:text-slate-400">Message
            <textarea value={annDraft.message} onChange={(e) => setAnnDraft({ ...annDraft, message: e.target.value })} rows={2} className="mt-1 w-full bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-md px-2 py-2 text-slate-900 dark:text-slate-100" />
          </label>
          <div className="flex items-center gap-3">
            <label className="block text-xs text-slate-600 dark:text-slate-400">Color
              <input type="color" value={annDraft.color} onChange={(e) => setAnnDraft({ ...annDraft, color: e.target.value })} className="ml-2 align-middle w-9 h-8 rounded border border-slate-300 dark:border-slate-700" />
            </label>
          </div>
          <div className="space-y-1 text-sm text-slate-700 dark:text-slate-300">
            <label className="flex items-center gap-2"><input type="checkbox" checked={annDraft.business_closed} onChange={(e) => setAnnDraft({ ...annDraft, business_closed: e.target.checked })} /> Business closed</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={annDraft.no_time_off} onChange={(e) => setAnnDraft({ ...annDraft, no_time_off: e.target.checked })} /> Don&apos;t allow time off</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={annDraft.announcement} onChange={(e) => setAnnDraft({ ...annDraft, announcement: e.target.checked })} /> Announcement</label>
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <button onClick={() => setAnnDraft(null)} className="px-3 py-1.5 text-sm rounded-md border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800">Cancel</button>
            <button onClick={saveAnnotation} disabled={busy || !annDraft.title} className="px-3 py-1.5 text-sm rounded-md bg-emerald-500 text-slate-950 font-medium hover:bg-emerald-400 disabled:opacity-50">Save</button>
          </div>
        </Modal>
      )}

      {eventListOpen && (
        <Modal onClose={() => setEventListOpen(false)} className="max-w-md space-y-3">
          <h2 className="font-semibold text-slate-900 dark:text-slate-100">Events to choose</h2>
          <p className="text-xs text-slate-500">These shifts don&apos;t say which event they are for yet. Open one, check the event, and save it.</p>
          <div className="space-y-2">
            {badgedShifts.map((s) => (
              <button
                key={s.id}
                onClick={() => editShift(s, true)}
                className="w-full text-left rounded-md border border-slate-300 dark:border-slate-700 px-3 py-2 text-sm hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <div className="text-slate-800 dark:text-slate-200">
                  {dayLabel(nyDate(s.starts_at))} {fmtTime(s.starts_at)}–{fmtTime(s.ends_at)} · {nameById.get(s.employee_id ?? "") ?? s.profiles?.full_name ?? "—"}
                </div>
                <div className="text-xs text-amber-700 dark:text-amber-300">{eventBadgeText(badges.get(s.id)!)}</div>
              </button>
            ))}
          </div>
          <div className="flex justify-end pt-1">
            <button onClick={() => setEventListOpen(false)} className="px-3 py-1.5 text-sm rounded-md border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800">Close</button>
          </div>
        </Modal>
      )}

      {draft && (
        <Modal onClose={() => setDraft(null)} className="max-w-md space-y-3">
          <h2 className="font-semibold text-slate-900 dark:text-slate-100">{draft.id ? "Edit shift" : "New shift"}</h2>

          {/* Suggestions: shift types with default times */}
          {!draft.id && shiftTypes.some((t) => t.default_start && t.default_end) && (
            <div>
              <div className="text-xs text-slate-500 mb-1">Suggestions</div>
              <div className="grid grid-cols-2 gap-2">
                {shiftTypes.filter((t) => t.default_start && t.default_end).map((t) => {
                  const d = draft.starts_at.slice(0, 10);
                  return (
                    <button
                      key={t.id}
                      onClick={() => setDraft({ ...draft, position: t.name, starts_at: `${d}T${t.default_start!.slice(0, 5)}`, ends_at: `${d}T${t.default_end!.slice(0, 5)}` })}
                      style={{ borderLeft: `4px solid ${t.color}` }}
                      className="text-left text-xs rounded-md border border-slate-300 dark:border-slate-700 px-2 py-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <div className="font-medium text-slate-800 dark:text-slate-200">{fmtT(t.default_start)}–{fmtT(t.default_end)}</div>
                      <div className="text-slate-500">{t.name}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs text-slate-600 dark:text-slate-400">Employee
              <select value={draft.employee_id} onChange={(e) => setDraft({ ...draft, employee_id: e.target.value })} className="mt-1 w-full bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-md px-2 py-2 text-slate-900 dark:text-slate-100">
                <option value="">Open (unassigned)</option>
                {employees.map((e) => <option key={e.id} value={e.id}>{displayNameOrId(e.full_name, e.id)}</option>)}
              </select>
            </label>
            {!draft.id && !draft.employee_id && (
              <label className="block text-xs text-slate-600 dark:text-slate-400">How many
                <input type="number" min={1} max={20} value={howMany} onChange={(e) => setHowMany(Number(e.target.value))} className="mt-1 w-full bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-md px-2 py-2 text-slate-900 dark:text-slate-100" />
              </label>
            )}
          </div>
          {draft.employee_id && draft.starts_at && (() => {
            // Same resolver as the save check: dated rows, then the
            // weekly pattern, time off on top.
            const day = resolveDay(draft.employee_id, draft.starts_at.slice(0, 10), availability);
            const spans = (kind: string) =>
              day.blocks
                .filter((b) => b.kind === kind)
                .map((b) => `${b.source === "weekly" ? "↻ " : ""}${formatSpan(b.from, b.to)}`)
                .join(", ");
            const pref = spans("preferred"), avail = spans("available"), unavail = spans("unavailable");
            return (
              <div className="rounded-md border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/40 px-3 py-2 text-xs space-y-1">
                <div className="text-slate-600 dark:text-slate-400">Availability that day</div>
                {day.timeOff && (
                  <div className="text-rose-500 dark:text-rose-300">
                    {day.timeOff === "pending" ? "Time-off request pending" : "Time off (approved)"}
                  </div>
                )}
                {pref && <div className="text-sky-600 dark:text-sky-300">Prefers: {pref}</div>}
                {avail && <div className="text-emerald-600 dark:text-emerald-300">Available: {avail}</div>}
                {unavail && <div className="text-rose-500 dark:text-rose-300">Can&apos;t work: {unavail}</div>}
                {!day.timeOff && day.blocks.length === 0 && <div className="text-slate-500">No availability submitted.</div>}
              </div>
            );
          })()}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs text-slate-600 dark:text-slate-400">Start
              <input type="datetime-local" value={draft.starts_at} onChange={(e) => setDraft({ ...draft, starts_at: e.target.value })} className="mt-1 w-full min-w-0 bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-md px-2 py-2 text-slate-900 dark:text-slate-100" />
            </label>
            <label className="block text-xs text-slate-600 dark:text-slate-400">End
              <input type="datetime-local" value={draft.ends_at} onChange={(e) => setDraft({ ...draft, ends_at: e.target.value })} className="mt-1 w-full min-w-0 bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-md px-2 py-2 text-slate-900 dark:text-slate-100" />
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs text-slate-600 dark:text-slate-400">Shift type
              <select value={draft.position} onChange={(e) => setDraft({ ...draft, position: e.target.value })} className="mt-1 w-full min-w-0 bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-md px-2 py-2 text-slate-900 dark:text-slate-100">
                <option value="">—</option>
                {shiftTypes.map((t) => <option key={t.id} value={t.name}>{t.name}</option>)}
              </select>
            </label>
            <label className="block text-xs text-slate-600 dark:text-slate-400">Location
              <select value={draft.location_id} onChange={(e) => setDraft({ ...draft, location_id: e.target.value })} className="mt-1 w-full min-w-0 bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-md px-2 py-2 text-slate-900 dark:text-slate-100">
                <option value="">—</option>
                {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </label>
          </div>
          {draftEvents !== null && (
            <div>
              {!draftDropdown ? (
                <div className="text-xs text-slate-500">
                  {draftEvents === "loading" ? "Looking up that day's events…" : "Couldn't load this shift's events. Saving won't change its event."}
                </div>
              ) : (
                <>
                  <label className="block text-xs text-slate-600 dark:text-slate-400">{eventFieldLabel(draft.position)}
                    <select
                      value={draftEventId ?? "none"}
                      onChange={(e) => setEventPick(e.target.value === "none" ? "none" : Number(e.target.value))}
                      className="mt-1 w-full min-w-0 bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-md px-2 py-2 text-slate-900 dark:text-slate-100"
                    >
                      <option value="none">None</option>
                      {draftDropdown.options.map((ev) => <option key={ev.id} value={ev.id}>{eventOptionLabel(ev)}</option>)}
                    </select>
                  </label>
                  {draftCurrentEvent && draftDate !== null && movedOffSavedEvent({ currentEvent: draftCurrentEvent, savedDate: draft.saved_date, date: draftDate }) && (
                    <div className="text-xs text-amber-700 dark:text-amber-300 mt-1">This shift was on {draftCurrentEvent.name}, which is on another day. Saving takes it off that event.</div>
                  )}
                  {eventPick === null && draft.deal_id === null && draftEventId !== null && (
                    <div className="text-xs text-slate-500 mt-1">Picked because this shift covers the whole event. Nothing changes until you save.</div>
                  )}
                  {draftDropdown.suggested && (
                    <div className="text-xs text-slate-500 mt-1">Suggested: {draftDropdown.suggested.name}</div>
                  )}
                  {draftEventId === null && draftFitting.length > 1 && (
                    <div className="text-xs text-amber-700 dark:text-amber-300 mt-1">More than one event fits this shift. Choose the right one, or None if it is for neither.</div>
                  )}
                </>
              )}
            </div>
          )}
          <label className="block text-xs text-slate-600 dark:text-slate-400">Notes
            <input value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} className="mt-1 w-full bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-md px-2 py-2 text-slate-900 dark:text-slate-100" />
          </label>
          {err && <div className="text-sm text-rose-300">{err}</div>}
          {longSave !== null && (
            <div className="rounded-md border border-rose-300 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-sm text-rose-900 dark:text-rose-200">
              This shift is {formatHours(longSave)} hours long. Save anyway?
            </div>
          )}
          {availConfirmed && availSave && (() => {
            if (availSave.kind === "unavailable") {
              return (
                <div className="rounded-md border border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/40 px-3 py-2 text-sm text-amber-900 dark:text-amber-200">
                  Couldn&apos;t read {nameById.get(draft.employee_id) ?? "this person"}&apos;s availability, so we
                  can&apos;t tell whether they can work this. Try again, or save anyway.
                </div>
              );
            }
            const { title, lines } = describeForSave(availSave.mismatch, nameById.get(draft.employee_id));
            const noneOnFile = availSave.mismatch.reasons.every((r) => r.kind === "no_availability");
            return (
              <div
                className={`rounded-md border px-3 py-2 text-sm space-y-0.5 ${
                  noneOnFile
                    ? "border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40 text-slate-800 dark:text-slate-200"
                    : "border-amber-300 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200"
                }`}
              >
                <div className="font-medium">{title}</div>
                {lines.map((l, i) => (
                  <div key={i}>{l}</div>
                ))}
              </div>
            );
          })()}
          <div className="flex items-center justify-between pt-2">
            {draft.id ? (
              <button onClick={remove} disabled={busy} className="text-sm text-rose-400 hover:text-rose-300">Delete</button>
            ) : <span />}
            <div className="flex gap-2">
              <button onClick={() => setDraft(null)} className="px-3 py-1.5 text-sm rounded-md border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800">Cancel</button>
              <button onClick={() => save(longSave !== null, availConfirmed)} disabled={busy} className="px-3 py-1.5 text-sm rounded-md bg-emerald-500 text-slate-950 font-medium hover:bg-emerald-400 disabled:opacity-50">
                {busy ? "Submitting…" : longSave !== null || availConfirmed ? "Save anyway" : "Submit"}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {availAdd && (() => {
        const name = nameById.get(availAdd.employeeId) ?? "this person";
        return (
          <AvailabilityForm
            date={availAdd.date}
            today={today}
            person={{ id: availAdd.employeeId, name }}
            onClose={() => setAvailAdd(null)}
            onSaved={(saved, fields) => availabilityAdded(name, availAdd.date, saved, fields)}
          />
        );
      })()}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Manager matrix view: employees down the side, days across the top.
// ---------------------------------------------------------------------------
function ManagerMatrix({
  dates,
  employees,
  inactiveEmployees,
  shiftsForDay,
  shiftHours,
  colorByType,
  editShift,
  newShift,
  fmtTime,
  dayLabel,
  availability,
  addAvailability,
  today,
  badges,
  eventNames,
}: {
  dates: string[];
  employees: Profile[];
  inactiveEmployees: Profile[];
  shiftsForDay: (d: string) => ShiftWithEmployee[];
  shiftHours: (s: ShiftWithEmployee) => number;
  colorByType: Map<string, string>;
  editShift: (s: ShiftWithEmployee, fromBadge?: boolean) => void;
  newShift: (d: string, employeeId?: string) => void;
  fmtTime: (iso: string | null) => string;
  dayLabel: (d: string) => string;
  availability: AvailabilityRow[];
  addAvailability: (employeeId: string, d: string) => void;
  today: string;
  badges: Map<number, EventBadge>;
  eventNames: Record<number, string>;
}) {
  function cellShifts(date: string, employeeId: string | null) {
    return shiftsForDay(date).filter((s) =>
      employeeId === null ? !s.employee_id : s.employee_id === employeeId,
    );
  }
  function weekHoursFor(employeeId: string | null) {
    return dates.reduce(
      (sum, d) => sum + cellShifts(d, employeeId).reduce((a, s) => a + shiftHours(s), 0),
      0,
    );
  }

  // Seven equal day columns that share whatever width the page has. The
  // wrapper's min-width is the point below which the grid scrolls sideways
  // instead (tablet and phone); every laptop and desktop width fits.
  const cols = `160px repeat(7, minmax(0, 1fr))`;

  function Chip({ s }: { s: ShiftWithEmployee }) {
    const color = s.position ? colorByType.get(s.position) : undefined;
    const badge = badges.get(s.id);
    return (
      <div
        style={color ? { borderLeft: `4px solid ${color}` } : undefined}
        className="rounded-md text-[11px] mb-1 border bg-slate-100 dark:bg-slate-800/70 border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200"
      >
        <button onClick={() => editShift(s)} className="w-full text-left px-2 py-1">
          <div className="font-medium whitespace-nowrap truncate">{fmtTime(s.starts_at)}–{fmtTime(s.ends_at)}</div>
          {s.position && <div className="text-slate-500 truncate">{s.position}</div>}
          <EventName shift={s} names={eventNames} />
          {s.employee_id && (
            <div className={`truncate ${s.acknowledged_at ? "text-emerald-500" : "text-slate-500"}`}>
              {s.acknowledged_at ? "✓ confirmed" : "awaiting confirm"}
            </div>
          )}
        </button>
        {badge && (
          <div className="px-2 pb-1">
            <button
              onClick={() => editShift(s, true)}
              title={eventBadgeText(badge)}
              className="block w-full text-left truncate rounded bg-amber-100 dark:bg-amber-900/40 px-1 text-[10px] text-amber-800 dark:text-amber-200"
            >
              {eventBadgeText(badge)}
            </button>
          </div>
        )}
      </div>
    );
  }

  function Row({ id, label, sub, tint, inactive }: { id: string | null; label: string; sub: string; tint?: boolean; inactive?: boolean }) {
    return (
      <div className="grid border-b border-slate-200 dark:border-slate-800" style={{ gridTemplateColumns: cols }}>
        <div className={`px-3 py-2 border-r border-slate-200 dark:border-slate-800 sticky left-0 z-10 ${tint ? "bg-emerald-50 dark:bg-emerald-950/30" : inactive ? "bg-amber-50 dark:bg-amber-950/30" : "bg-white dark:bg-slate-900"}`}>
          <div className="text-sm font-medium text-slate-800 dark:text-slate-200 truncate">{label}</div>
          <div className="text-[11px] text-slate-500">{sub}</div>
        </div>
        {dates.map((d, i) => {
          const cs = cellShifts(d, id);
          // Open shifts belong to nobody, so they have no availability.
          const avail = id === null || inactive ? null : availabilityCell(resolveDay(id, d, availability));
          return (
            <div key={i} className={`min-w-0 px-1.5 py-1.5 border-r border-slate-200 dark:border-slate-800 min-h-[56px] ${tint ? "bg-emerald-50/40 dark:bg-emerald-950/10" : avail ? CELL_BG[avail.state] : ""}`}>
              {avail && id !== null && (
                // Not on a day gone by, nor over approved time off, which
                // outranks anything added under it.
                d < today || avail.state === "time_off" ? (
                  <AvailabilityNote a={avail} />
                ) : (
                  <button
                    onClick={() => addAvailability(id, d)}
                    title={`${avail.title}. Click to add availability.`}
                    aria-label={`Add availability for ${label}, ${shortDate(d)}`}
                    className="flex w-full items-start justify-between gap-1 text-left rounded hover:bg-slate-200/70 dark:hover:bg-slate-700/50"
                  >
                    <span className="min-w-0"><AvailabilityNote a={avail} /></span>
                    <span aria-hidden className="text-[11px] leading-none text-slate-400">+</span>
                  </button>
                )
              )}
              {cs.map((s) => <Chip key={s.id} s={s} />)}
              {!inactive && (
                <button
                  onClick={() => newShift(d, id ?? "")}
                  className="w-full text-[11px] text-slate-400 hover:text-emerald-500 border border-dashed border-slate-300 dark:border-slate-700 bg-white/70 dark:bg-slate-900/50 rounded-md py-1"
                >
                  + Add
                </button>
              )}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
      <div className="min-w-[1180px]">
      {/* Header */}
      <div className="grid bg-slate-100 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800" style={{ gridTemplateColumns: cols }}>
        <div className="px-3 py-2 sticky left-0 bg-slate-100 dark:bg-slate-800/60 z-10 text-xs font-medium text-slate-500">Staff</div>
        {dates.map((d, i) => (
          <div key={i} className="px-2 py-2 text-xs font-medium text-slate-600 dark:text-slate-400 border-l border-slate-200 dark:border-slate-800">
            {shortWeekday(d)} {dayLabel(d)}
          </div>
        ))}
      </div>
      {/* Open shifts row */}
      <Row id={null} label="Open shifts" sub={`${weekHoursFor(null).toFixed(1)}h open`} tint />
      {/* Employee rows */}
      {employees.map((e) => (
        <Row key={e.id} id={e.id} label={displayNameOrId(e.full_name, e.id)} sub={`${weekHoursFor(e.id).toFixed(1)}h`} />
      ))}
      {/* Inactive people who still hold a shift this week: the shift is never hidden. Open it and give it to someone. */}
      {inactiveEmployees.map((e) => (
        <Row key={e.id} id={e.id} inactive label={`${displayNameOrId(e.full_name, e.id)} (inactive)`} sub={`${weekHoursFor(e.id).toFixed(1)}h · not on the schedule, reassign`} />
      ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Availability in a grid cell (lib/availabilityCell.ts decides the words).
// Full-day states shade the whole cell; hours are one or two faint lines so
// the shift cards stay the focus; nothing on file is a faint marker that must
// not read as unavailable.
// ---------------------------------------------------------------------------
// Grey with a faint hatch, so a day off reads at a glance in either theme.
const CELL_OFF =
  "bg-slate-100 dark:bg-slate-800/70 bg-[repeating-linear-gradient(135deg,transparent_0_6px,rgba(100,116,139,0.12)_6px_12px)]";
const CELL_BG: Record<CellAvailability["state"], string> = {
  time_off: CELL_OFF,
  unavailable: CELL_OFF,
  time_off_pending: "bg-amber-50 dark:bg-amber-950/25",
  hours: "",
  none: "",
};

const LINE_TEXT: Record<CellLine["kind"], string> = {
  unavailable: "text-rose-600/90 dark:text-rose-300/80",
  preferred: "text-sky-700/90 dark:text-sky-300/80",
  available: "text-emerald-700/90 dark:text-emerald-400/80",
};

// A linked shift's event, on its chip. No name, no line.
function EventName({ shift, names }: { shift: ShiftWithEmployee; names: Record<number, string> }) {
  const name = shift.deal_id != null ? names[shift.deal_id] : undefined;
  if (!name) return null;
  return <div title={name} className="truncate text-slate-700 dark:text-slate-300">{name}</div>;
}

function AvailabilityNote({ a }: { a: CellAvailability }) {
  if (a.state === "hours") {
    return (
      <div title={a.title} className="mb-1 px-0.5 text-[10px] leading-tight">
        {a.lines.map((l) => (
          <div key={l.kind} className={`truncate ${LINE_TEXT[l.kind]}`}>{l.text}</div>
        ))}
      </div>
    );
  }
  const text =
    a.state === "none"
      ? "text-slate-400 dark:text-slate-600 italic font-normal normal-case tracking-normal"
      : a.state === "time_off_pending"
        ? "text-amber-700 dark:text-amber-300"
        : "text-slate-500 dark:text-slate-400";
  return (
    <div title={a.title} className={`mb-1 px-0.5 text-[10px] leading-tight font-semibold uppercase tracking-wide truncate ${text}`}>
      {a.label}
    </div>
  );
}
