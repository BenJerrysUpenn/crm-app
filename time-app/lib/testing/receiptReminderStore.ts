// An in-memory ReceiptReminderStore (lib/receiptReminders/store.ts) for the
// receipt reminder tests. Test support only. It keeps what the Postgres store
// gets from migration 67: one row per subject_key, a charge tied to one
// reminder, a follow-up claimed only while it is null, a photo recorded once.
// tests/receiptRemindersPg.test.ts at the crm-app root runs the real one.

import type { ChargeRow, CrewRow, Person, ReceiptReminderStore, ReminderRow, Reply } from "../receiptReminders/store.ts";

export type StoredReminder = ReminderRow & Partial<Omit<Reply, "replied_at">> & { followup_ts: string | null; closed_how: string | null };

export type MemoryReceiptReminderStore = ReceiptReminderStore & {
  migrated_: boolean;
  /** What the clock says when a row is claimed. */
  clock: () => number;
  crew: CrewRow[];
  filed: { deal_id: number; profile_id: string }[];
  charges: ChargeRow[];
  holders: { id: string; company_card4: string | null; manager: boolean }[];
  persons: Person[];
  rows: StoredReminder[];
  photos: Map<string, "sending" | "sent" | "unreadable">;
  writes: number;
};

export function memoryReceiptReminderStore(init: Pick<MemoryReceiptReminderStore, "clock" | "persons" | "holders">): MemoryReceiptReminderStore {
  let nextId = 1;
  const byId = (id: number) => s.rows.find((r) => r.id === id)!;
  const s: MemoryReceiptReminderStore = {
    ...init,
    migrated_: true,
    crew: [],
    filed: [],
    charges: [],
    rows: [],
    photos: new Map(),
    writes: 0,

    migrated: async () => s.migrated_,
    open: async () => s.rows.filter((r) => r.closed_how === null).map((r) => ({ ...r })),
    crews: async (from, to) => s.crew.filter((c) => c.event_date >= from && c.event_date <= to),
    forms: async (ids) => s.filed.filter((f) => ids.includes(f.deal_id)),
    asked: async (keys) => s.rows.map((r) => r.subject_key).filter((k) => keys.includes(k)),
    chargesOf: async (ids) => s.charges.filter((c) => c.reminder_id !== null && ids.includes(c.reminder_id)).map((c) => ({ ...c })),
    newCharges: async (since) => s.charges.filter((c) => !c.resolved_at && c.reminder_id === null && c.charged_on >= since).map((c) => ({ ...c })),
    cardPeople: async () => s.holders,
    people: async (ids) => s.persons.filter((p) => ids.includes(p.id)),
    async claim(row, keys) {
      s.writes += 1;
      const mine = s.charges.filter((c) => keys.includes(c.charge_key) && c.reminder_id === null && !c.resolved_at);
      if (s.rows.some((r) => r.subject_key === row.subject_key) || mine.length !== keys.length) return null;
      const id = nextId++;
      for (const c of mine) c.reminder_id = id;
      s.rows.push({
        ...row, id, post_ts: null, posted_at: null, claimed_at: new Date(s.clock()).toISOString(),
        followup_outcome: null, followup_ts: null, replied_at: null, closed_how: null,
      });
      return id;
    },
    async markPosted(id, posted) {
      s.writes += 1;
      Object.assign(byId(id), posted);
    },
    async drop(id) {
      s.writes += 1;
      s.rows = s.rows.filter((r) => r.id !== id);
      for (const c of s.charges) if (c.reminder_id === id) c.reminder_id = null;
    },
    async claimFollowup(id, outcome) {
      s.writes += 1;
      if (byId(id).followup_outcome !== null) return false;
      byId(id).followup_outcome = outcome;
      return true;
    },
    async settleFollowup(id, patch) {
      s.writes += 1;
      Object.assign(byId(id), patch);
    },
    async recordReply(id, reply) {
      s.writes += 1;
      Object.assign(byId(id), reply);
    },
    async close(id, how) {
      s.writes += 1;
      byId(id).closed_how = how;
    },
    files: async () => [...s.photos.keys()],
    async claimFile(fileId) {
      s.writes += 1;
      if (s.photos.has(fileId)) return false;
      s.photos.set(fileId, "sending");
      return true;
    },
    async settleFile(fileId, outcome) {
      s.writes += 1;
      s.photos.set(fileId, outcome);
    },
    async dropFile(fileId) {
      s.writes += 1;
      s.photos.delete(fileId);
    },
  };
  return s;
}
