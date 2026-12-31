// When and whom the receipt reminders ask (the owner, 2026-12-30,
// withers-ventures-home #994). Pure: no database, no Slack.
//
//   * Mileage: one ask per person per day, an hour after their last event of
//     the day ends. An ask that would land after 9pm or before 10am waits for
//     10am.
//   * Card receipts: as soon as the charge is known, between 9am and 9pm.
//   * One follow-up, at 10am the next day.
//
// All clock times are New York.

import { addDays, nyWallClock } from "../coverage";
import { nyInstant } from "../cashCount/plan";
import type { CardPerson, ChargeRow, CrewRow, EventForm } from "./store";

export const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const MORNING = 10 * 60;
const CARD_FROM = 9 * 60;
const EVENING = 21 * 60;
const AFTER_EVENT_MIN = 60;
/** An event this many days old is no longer asked about: the job was off too long. */
export const ASK_DAYS = 3;
/** Threads are read for this long after the post. */
export const THREAD_DAYS = 10;
/** A reminder nobody settled is closed after this long; the owner's email has carried it since day 3. */
export const KEEP_OPEN_DAYS = 45;

/** A person's events on one day: one ask. */
export type MileageAsk = {
  subjectKey: string;
  profileId: string;
  eventDate: string;
  dealIds: number[];
  /** "Bond Collective", or "Bond Collective and Natera". */
  label: string;
  dueAt: number;
};

const minutesOf = (hhmm: string | null): number | null => {
  const m = /^(\d{1,2}):(\d{2})/.exec((hhmm ?? "").trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** When the event ends. An end before its start is past midnight; with no end, their shift's end. */
function eventEnd(c: CrewRow): number {
  const end = minutesOf(c.end_time);
  if (end === null) return Date.parse(c.shift_ends_at);
  const start = minutesOf(c.start_time);
  return nyInstant(start !== null && end < start ? addDays(c.event_date, 1) : c.event_date, end);
}

/** `at`, or the next 10am when `at` is after 9pm or before 10am. */
function inWakingHours(at: number): number {
  const { date, minutes } = nyWallClock(new Date(at).toISOString());
  if (minutes < MORNING) return nyInstant(date, MORNING);
  if (minutes > EVENING) return nyInstant(addDays(date, 1), MORNING);
  return at;
}

export function joinNames(names: string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** One ask per person per event day, in the order they fall due. */
export function mileageAsks(crews: CrewRow[]): MileageAsk[] {
  const byPersonDay = new Map<string, CrewRow[]>();
  for (const c of crews) {
    const key = `mileage:${c.profile_id}:${c.event_date}`;
    byPersonDay.set(key, [...(byPersonDay.get(key) ?? []), c]);
  }
  return [...byPersonDay]
    .map(([subjectKey, rows]) => {
      const events = [...new Map([...rows].sort((a, b) => eventEnd(a) - eventEnd(b)).map((r) => [r.deal_id, r])).values()];
      return {
        subjectKey,
        profileId: rows[0].profile_id,
        eventDate: rows[0].event_date,
        dealIds: events.map((e) => e.deal_id),
        label: joinNames([...new Set(events.map((e) => e.name?.trim() || "the catering event"))]),
        dueAt: inWakingHours(Math.max(...rows.map(eventEnd)) + AFTER_EVENT_MIN * MIN),
      };
    })
    .sort((a, b) => a.dueAt - b.dueAt);
}

/** Has this person filed a form or a ride record for any of these events? That settles their mileage ask. */
export function hasForm(forms: EventForm[], profileId: string, dealIds: number[]): boolean {
  return forms.some((f) => f.profile_id === profileId && dealIds.includes(f.deal_id));
}

/** Is it a time of day to post about card charges? */
export function cardHours(now: number): boolean {
  const { minutes } = nyWallClock(new Date(now).toISOString());
  return minutes >= CARD_FROM && minutes < EVENING;
}

/** Card charges the same people are asked about: one ask. */
export type CardAsk = {
  subjectKey: string;
  profileIds: string[];
  charges: ChargeRow[];
  /** "1 card charge", or "3 card charges". */
  label: string;
};

/**
 * The charges by who is asked: the person whose card it is, else every manager
 * on the schedule. Charges nobody can be asked about are left out.
 */
export function cardAsks(charges: ChargeRow[], people: CardPerson[]): CardAsk[] {
  const managers = people.filter((p) => p.manager).map((p) => p.id);
  const byPeople = new Map<string, { profileIds: string[]; charges: ChargeRow[] }>();
  for (const c of charges) {
    const holder = people.find((p) => p.company_card4 === c.card4);
    const profileIds = holder ? [holder.id] : managers;
    if (profileIds.length === 0) continue;
    const key = profileIds.join(",");
    const group = byPeople.get(key) ?? { profileIds, charges: [] };
    group.charges.push(c);
    byPeople.set(key, group);
  }
  return [...byPeople.values()].map((g) => ({
    ...g,
    subjectKey: `card:${g.charges[0].charge_key}`,
    label: `${g.charges.length} card charge${g.charges.length === 1 ? "" : "s"}`,
  }));
}

/** The follow-up: 10am the day after the post, or too late a day after that. */
export function followupStep(postedAt: number, now: number): "wait" | "due" | "expired" {
  const { date } = nyWallClock(new Date(postedAt).toISOString());
  const due = nyInstant(addDays(date, 1), MORNING);
  if (now < due) return "wait";
  return now < due + DAY ? "due" : "expired";
}

export const daysSince = (at: number, now: number) => (now - at) / DAY;
