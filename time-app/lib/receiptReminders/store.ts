// What the receipt reminders read and write in the database, as one interface.
// The bj-box job (scripts/receipt-reminders.ts at the crm-app root) gives run.ts
// the direct-Postgres store in lib/receiptRemindersPg.ts; the tests give it the
// in-memory one in lib/testing/receiptReminderStore.ts. Rules live in plan.ts
// and run.ts, never here.
//
// Every method throws when the database cannot be read or written; run.ts
// decides what a failure means for the tick.

import type { Person } from "../cashCount/store";
import type { CrewShift } from "../handPlacedCrew";

export type { Person };

export type Kind = "mileage" | "card";

/** A catering event that can have a crew. */
export type EventRow = {
  deal_id: number;
  /** YYYY-MM-DD. */
  event_date: string;
  /** "HH:MM", New York; null when the deal has none. */
  start_time: string | null;
  end_time: string | null;
  /** The company, else the venue; null when the deal names neither. */
  name: string | null;
};

/** A card charge the books hold for its receipt (receipt_charges). */
export type ChargeRow = {
  charge_key: string;
  card4: string;
  charged_on: string;
  merchant: string;
  amount_cents: number;
  resolved_at: string | null;
  reminder_id: number | null;
};

/** One person's mileage form or ride record for one deal. */
export type EventForm = { deal_id: number; profile_id: string };

/** Someone a card charge can be asked of: a card holder, or a manager on the schedule. */
export type CardPerson = { id: string; company_card4: string | null; manager: boolean };

/** What a reminder is recorded with before it is posted. */
export type NewReminder = {
  kind: Kind;
  subject_key: string;
  event_date: string | null;
  deal_ids: number[];
  label: string;
  profile_ids: string[];
  slack_user_ids: string[];
  channel_id: string;
};

/** An open receipt_reminders row (migration 67). */
export type ReminderRow = NewReminder & {
  id: number;
  post_ts: string | null;
  claimed_at: string;
  posted_at: string | null;
  followup_outcome: string | null;
  replied_at: string | null;
};

export type Reply = { replied_at: string; reply_by: string; reply_text: string };

export type ReceiptReminderStore = {
  /** False before migration 67. */
  migrated(): Promise<boolean>;
  /** Every reminder not closed yet, oldest first. */
  open(): Promise<ReminderRow[]>;
  /** Booked, finished and marketing events on the days [from, to]. */
  events(from: string, to: string): Promise<EventRow[]>;
  /** The shifts starting in [fromIso, toIso) of people on the schedule who have a car. */
  carShifts(fromIso: string, toIso: string): Promise<CrewShift[]>;
  /** Who has filed a mileage form or a ride record for these deals. */
  forms(dealIds: number[]): Promise<EventForm[]>;
  /** Which of these subject keys already have a reminder. */
  asked(subjectKeys: string[]): Promise<string[]>;
  /** The charges these reminders asked about. */
  chargesOf(reminderIds: number[]): Promise<ChargeRow[]>;
  /** Charges still waiting, made on `since` or later, that nobody has been asked about, oldest first. */
  newCharges(since: string): Promise<ChargeRow[]>;
  /** Who holds each card, and the managers on the schedule. */
  cardPeople(): Promise<CardPerson[]>;
  people(ids: string[]): Promise<Person[]>;
  /**
   * Record a reminder before it is posted, and tie its charges to it, in one
   * transaction. Null when the subject is already recorded, or any charge was
   * asked about or settled meanwhile.
   */
  claim(row: NewReminder, chargeKeys: string[]): Promise<number | null>;
  markPosted(id: number, posted: { post_ts: string; posted_at: string }): Promise<void>;
  /** Remove a reminder Slack refused; its charges are free for the next tick. */
  drop(id: number): Promise<void>;
  /** Set a follow-up outcome only while it is still null. True when this call set it. */
  claimFollowup(id: number, outcome: "sending" | "not_needed" | "expired", at: string): Promise<boolean>;
  /** Settle a claimed follow-up: sent, failed, or released (outcome null) for the next tick. */
  settleFollowup(id: number, patch: { followup_outcome: "sent" | "failed" | null; followup_ts?: string }): Promise<void>;
  recordReply(id: number, reply: Reply): Promise<void>;
  close(id: number, how: "settled" | "expired", at: string): Promise<void>;
  /** Slack file ids already recorded for these reminders. */
  files(reminderIds: number[]): Promise<string[]>;
  /** Record a photo before it is sent on. False when it is already recorded. */
  claimFile(fileId: string, reminderId: number): Promise<boolean>;
  settleFile(fileId: string, outcome: "sent" | "unreadable"): Promise<void>;
  /** Forget a photo whose email failed or got no answer, so the next tick sends it again. */
  dropFile(fileId: string): Promise<void>;
};
