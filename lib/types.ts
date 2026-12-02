import type { NamedDiscount } from "./namedDiscounts";

export type Deal = {
  id: number;
  stage: string;
  company: string | null;
  contact_first_name: string | null;
  contact_last_name: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  day_of_contact_name: string | null;
  day_of_contact_phone: string | null;
  event_date: string | null;
  event_start_time: string | null;
  event_end_time: string | null;
  event_type: string | null;
  event_name: string | null;
  venue_name: string | null;
  venue_address: string | null;
  guest_count: number | null;
  package_name: string | null;
  flavors: string | null;
  toppings: string | null;
  extras: string | null;
  staff_count: number | null;
  setup_count: number | null;
  labor_hours: number | null;
  round_trip_miles: number | null;
  drive_minutes: number | null;
  transport_mode: string | null;
  mileage_charge_eligible: number | null;
  departure_time: string | null;
  arrival_time: string | null;
  minimum_order_override: number;
  short_notice_surcharge: number;
  total_with_tax: number | null;
  subtotal_pretax: number | null;
  amount_paid: number | null;
  signed_contract_total: number | null;
  deposit_amount: number | null;
  payment_status: string;
  last_outbound_at: string | null;
  is_active: number;
  archived: number;
  tax_exempt: number;
  is_outdoor: number | null;
  // COI (certificate of insurance) — see lib/coi.ts and Catering-Manager
  // health/conformance.sql `revive.coi_required_unsent`. Both columns live on
  // the deals table.
  coi_required: number | null;
  coi_sent_at: string | null;
  // Billing address — the certificate-holder fallback when venue_address is
  // blank (lib/coi.ts composeBillingAddress).
  billing_street: string | null;
  billing_city: string | null;
  billing_state: string | null;
  billing_zip: string | null;
  notes: string | null;
  picklist_notes: string | null;
  lead_source: string | null;
  how_did_you_hear: string | null;
  // Channel + ad attribution, owned by Catering-Manager migration 024
  // (bj-finance #715). Optional: absent from rows until 024 is applied.
  source?: string | null;
  ad_platform?: string | null;
  ad_campaign_name?: string | null;
  ad_name?: string | null;
  // Winter menu, owned by Catering-Manager migration 026 (bj-finance #717).
  // custom_menu_line: the menu the quote prints in place of the package
  // name. price_override: per-guest price replacing the package's on every
  // quote of the deal. Optional: absent from rows until 026 is applied.
  custom_menu_line?: string | null;
  price_override?: number | null;
  // Referral Credit, owned by Catering-Manager migration 029 (bj-finance
  // #901): the Advocate this deal is credited to. Written only by the
  // database's referral functions. Optional: absent until 029 is applied.
  referred_by_advocate_id?: number | null;
  // Named discount lines, owned by Catering-Manager migration 028 (bj-finance
  // #900): Holiday Gift and Referral Credit, see lib/namedDiscounts.ts.
  // Optional: absent from rows until 028 is applied.
  named_discounts?: NamedDiscount[] | null;
  /** Wake date of a snooze, an Eastern YYYY-MM-DD (Catering-Manager migration 032).
   *  The deal is asleep while Open and this is after today; see lib/snooze.ts. */
  snoozed_until?: string | null;
  /** When the current snooze began (timestamptz). */
  snoozed_at?: string | null;
  created_at: string;
  updated_at: string;
};

export type ThreadMessage = {
  id: number;
  deal_id: number;
  gmail_message_id: string;
  direction: "inbound" | "outbound";
  sender: string | null;
  recipient: string | null;
  sent_at: string | null;
  subject: string | null;
  body: string | null;
  body_full: string | null;
};

export type QuoteJobStatus = "pending" | "running" | "done" | "error";
export type QuoteJobKind =
  | "quote"
  | "picklist"
  | "decline_below_min"
  | "decline_too_far"
  | "followup"
  | "retriage";

export type QuoteJob = {
  id: number;
  deal_id: number;
  status: QuoteJobStatus;
  kind: QuoteJobKind;
  created_at: string;
  processed_at: string | null;
  requested_by: string | null;
  payload: Record<string, unknown> | null;
  result: Record<string, unknown> | null;
  error_message: string | null;
  run_log: string | null;
};
