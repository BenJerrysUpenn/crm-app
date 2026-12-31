// Accounts that stand for people who never sign in or clock in here, so nobody
// is alerted that they missed a clock-in and no shift reminder is sent to them.
//
// "Event Temp" (the owner, 2026-12-31) holds the shifts of temporary workers
// paid as contractors at concession events. One account can hold several
// shifts at the same time. Its shifts still show on the schedule.

export const EVENT_TEMP_ID = "07425f93-cc4f-4cfb-b409-0bd26795f036";

const PLACEHOLDER_IDS: ReadonlySet<string> = new Set([EVENT_TEMP_ID]);

/** The shifts held by a real person: the ones a reminder or a missed clock-in is about. */
export function withoutPlaceholders<T extends { employee_id: unknown }>(shifts: T[]): T[] {
  return shifts.filter((s) => !PLACEHOLDER_IDS.has(s.employee_id as string));
}
