// Call desk types (bj-finance #409).
//
// The shapes here mirror the migrations exactly — the view `call_desk_queue`
// (defined by supabase/crm/003_call_desk_compliance.sql, superseding 001/002)
// and the `detail` JSON on an outreach_events 'called' row. Keep them in step
// with the migration; the migration is the source of truth.

/** One row of the `call_desk_queue` view. */
export type CallDeskRow = {
  prospect_id: number;
  name: string | null;
  company: string | null;
  title: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  category: string | null;
  status: string | null;
  last_outreach_at: string | null;
  ever_booked: boolean | null;
  deal_count: number | null;
  lifetime_value: number | null;
  last_event_date: string | null;
  notes: string | null;
  /** What the most recent touch of any kind was. */
  last_contact_type: "call" | "reply" | "email" | null;
  last_contact_at: string | null;
  last_call_event_id: number | null;
  last_call_at: string | null;
  last_disposition: Disposition | null;
  last_call_by: string | null;
  /** Set when a call was logged but never dispositioned. The UI must nag. */
  pending_disposition_event_id: number | null;
  calls_count: number;
  last_deal_id: number | null;
  last_deal_stage: string | null;
  last_event_type: string | null;
  last_deal_event_date: string | null;
  /** Every deal this prospect has in progress is snoozed (withers-ventures-home
   *  #777): off the queue unless a search finds them. Set by the queue route
   *  (lib/callDesk/snoozed.ts), not by the view. */
  snoozed?: boolean;
  /** package_name of the last booked deal — "party type" in the old CRM. */
  party_type_booked: string | null;
  booked_event_type: string | null;
  booked_guest_count: number | null;

  /* --- the lawful-dial gate (bj-finance #420) --------------------------- */

  /** Last paid booking's event date, YYYY-MM-DD. The purchase clock's origin. */
  last_paid_event_date: string | null;
  /** Last inbound reply / interest from them. The enquiry clock's origin. */
  last_inquiry_at: string | null;
  /** last_paid_event_date + 12 months (PA's window). */
  purchase_expires_on: string | null;
  /** last_inquiry_at + 90 days (PA's window). */
  inquiry_expires_on: string | null;
  /** Which clock produced ebr_expires_on. Null when there is no window at all. */
  ebr_basis: EbrBasis | null;
  /** The later of the two expiries, YYYY-MM-DD. Null when neither exists. */
  ebr_expires_on: string | null;
  /** ebr_expires_on is today or later, in Eastern. */
  ebr_active: boolean;
  /** Digits-only phone, the internal do-not-call key. */
  phone_digits: string | null;
  /**
   * This number is on the internal do-not-call list. Always false in practice:
   * the view drops those rows entirely. The column exists so a future
   * "show suppressed" view needs no migration.
   */
  phone_suppressed: boolean;
  dnc_status: DncStatus;
  dnc_checked_at: string | null;

  /* --- the National Do Not Call Registry (supabase/crm/022) -------------- */

  /** Looked up by the view on every read. Absent until crm/022 is applied:
   *  read it through registryStatus() in compliance.ts. */
  registry_status?: RegistryStatus | null;
  /** The day the copy the number was checked against was downloaded. */
  registry_obtained_on?: string | null;
};

/**
 * What the national registry says about a number. `listed` holds however old
 * the copy; `not_listed` only against a copy no more than 31 days old. `stale`
 * and `not_covered` both mean the number has not been checked.
 */
export type RegistryStatus = "listed" | "not_listed" | "stale" | "not_covered";

export const REGISTRY_STATUS_LABEL: Record<RegistryStatus, string> = {
  listed: "On the national list",
  not_listed: "Not on the national list",
  stale: "Not checked: our copy is too old",
  not_covered: "Not checked: area code not covered",
};

/** Which leg of the established business relationship a row's window rests on. */
export type EbrBasis = "purchase" | "inquiry";

/** Registry-scrub state per prospect (bj-finance #420). */
export type DncStatus =
  | "unknown"
  | "clear"
  | "national"
  | "pa_list"
  | "internal";

export const DNC_STATUS_LABEL: Record<DncStatus, string> = {
  unknown: "Not checked",
  clear: "Not on the Pennsylvania list",
  national: "On the national registry",
  pa_list: "On the Pennsylvania list",
  internal: "On our own list",
};

export type Disposition =
  | "no_answer"
  | "voicemail"
  | "spoke"
  | "interested"
  | "lost"
  | "do_not_call";

/** The `detail` JSON carried by an outreach_events row with event = 'called'. */
export type CalledDetail = {
  by: string;
  via: "call_desk";
  started_at: string;
  disposition: Disposition | null;
  dispositioned_at?: string;
  duration_seconds?: number;
  note?: string;
  recording_path?: string;
  recording_uploaded_at?: string;
  consent_confirmed?: boolean;
  /**
   * True when the call was placed outside the established-business-relationship
   * window with no fresh registry scrub — a knowing cold call (bj-finance
   * #424). Written by the route handler from its own re-read of
   * `call_desk_queue`, never from anything the client sends. Absent on a call
   * that was inside the window, so an old row and a warm call read the same.
   */
  outside_window?: true;
  /** The window's expiry as the queue saw it when the call was placed. */
  ebr_expires_on?: string;
  /** What the national registry said when the call was placed, and the date of
   *  the copy that said it: the record the 31-day rule asks for. `listed` here
   *  means the call rested on a booking (registryExempt). */
  registry_status?: RegistryStatus;
  registry_obtained_on?: string;
};

export const DISPOSITIONS: {
  value: Disposition;
  label: string;
  description: string;
}[] = [
  {
    value: "no_answer",
    label: "No answer",
    description: "Rang out — nobody picked up and no voicemail was left.",
  },
  {
    value: "voicemail",
    label: "Left voicemail",
    description: "Reached voicemail and left a message.",
  },
  {
    value: "spoke",
    label: "Spoke to them",
    description: "Had a real conversation, no catering interest yet.",
  },
  {
    value: "interested",
    label: "Interested",
    description: "Wants a quote or a date — generate a deal next.",
  },
  {
    value: "lost",
    label: "Not now / lost (keep emailing)",
    description:
      "No sale this time. Leaves the call queue, stays on the email list.",
  },
  {
    value: "do_not_call",
    label: "Do not call",
    description: "Asked to be left alone. Stops calls and outreach email.",
  },
];

export const DISPOSITION_VALUES: Disposition[] = DISPOSITIONS.map(
  (d) => d.value,
);

export function isDisposition(v: unknown): v is Disposition {
  return typeof v === "string" && (DISPOSITION_VALUES as string[]).includes(v);
}

export function dispositionLabel(v: string | null | undefined): string | null {
  if (!v) return null;
  return DISPOSITIONS.find((d) => d.value === v)?.label ?? v;
}
