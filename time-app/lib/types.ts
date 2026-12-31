// The roles a profile can hold. An owner can do everything a manager can
// (lib/roles.ts). Migration 42.
export const ROLES = ["owner", "manager", "employee"] as const;
export type Role = (typeof ROLES)[number];

export type Profile = {
  id: string; // uuid, references auth.users
  full_name: string | null;
  phone: string | null;
  role: Role;
  hourly_rate: number | null;
  active: boolean;
  // QuickBooks Payroll employee id (Intuit.ems.iop local id) — the only join
  // between this app and QBO, because names differ between the two systems and
  // between QBO's own endpoints (payroll spec 2.5). Optional because the column
  // arrives in migration 26; undefined means the column is not there yet.
  qbo_employee_id?: string | null;
  // Salaried or hourly, set by a manager on the Team page; null = not set.
  // The payroll sheet reads it (bj-finance #519, ruled 2026-09-22). Optional
  // for the same reason as qbo_employee_id: it arrives in migration 26.
  pay_type?: "hourly" | "salaried" | null;
  // When a manager archived this person (left the team); null = not archived.
  // Only the Team page reads it: `active` still means "on the schedule"
  // everywhere. Optional because the column arrives in migration 32;
  // undefined means the column is not there yet (lib/teamArchive.ts).
  archived_at?: string | null;
  // Overhead: left out of the payroll target (fixed payroll on the control
  // board, the Schedule page's hourly labor and its average rate), still
  // scheduled. Set by a manager (bj-finance #692, ruled 2026-10-15). Optional
  // because the column arrives in migration 45.
  is_overhead?: boolean;
  // Has a car they drive to catering events, so they are asked for a mileage
  // form after one (lib/receiptReminders/). Set by a manager on the Team page;
  // null = not known, not asked. Optional because the column arrives in
  // migration 67; undefined means the column is not there yet.
  has_car?: boolean | null;
  notif_prefs: Record<string, boolean> | null;
  // Staffing forms (lib/staffing/). Optional because the columns arrive in
  // migration 44; undefined means the column is not there yet. qbo_employee_id
  // is declared above; migrations 26 and 44 both add it with add column if
  // not exists, so it is one column whichever runs first.
  preferred_name?: string | null;
  start_date?: string | null; // YYYY-MM-DD
  last_day?: string | null; // YYYY-MM-DD
  has_workforce?: boolean; // finished QuickBooks Workforce self-setup
  created_at: string;
};

export type Location = {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  radius_meters: number;
  is_default: boolean;
  created_at: string;
};

export type Shift = {
  id: number;
  employee_id: string | null;
  location_id: number | null;
  starts_at: string; // ISO timestamptz
  ends_at: string; // ISO timestamptz
  position: string | null;
  notes: string | null;
  published: boolean;
  acknowledged_at: string | null;
  created_at: string;
  updated_at: string;
  // The event this shift is for: set on the shifts the CRM writes for a booked
  // deal, and by a manager in the shift popup. A manager assigns these
  // (lib/managerAssigns.ts).
  deal_id?: number | null;
};

export type TimeEntry = {
  id: number;
  employee_id: string;
  shift_id: number | null;
  location_id: number | null;
  clock_in_at: string;
  clock_in_lat: number | null;
  clock_in_lng: number | null;
  clock_in_accuracy_m: number | null;
  clock_in_distance_m: number | null;
  clock_out_at: string | null;
  clock_out_lat: number | null;
  clock_out_lng: number | null;
  clock_out_distance_m: number | null;
  status: "open" | "closed";
  manual: boolean;
  // Clock-out reminder bookkeeping (migration_20). See lib/clockoutReminder.ts.
  clockout_reminder_sent_at: string | null;
  clockout_reminder_snoozed_until: string | null;
  clockout_reminder_dismissed_at: string | null;
  created_at: string;
};

export type Notification = {
  id: number;
  user_id: string;
  type: string;
  title: string;
  body: string | null;
  sent_email: boolean;
  sent_sms: boolean;
  read_at: string | null;
  created_at: string;
};

// Joined shapes used by some views
export type ShiftWithEmployee = Shift & { profiles: Pick<Profile, "id" | "full_name"> | null };
export type TimeEntryWithEmployee = TimeEntry & { profiles: Pick<Profile, "id" | "full_name" | "hourly_rate"> | null };

export type Availability = {
  id: number;
  employee_id: string;
  weekday: number | null; // 0=Sun..6=Sat
  specific_date: string | null;
  start_time: string | null; // "HH:MM:SS"
  end_time: string | null;
  is_available: boolean;
  note: string | null;
  status: "pending" | "approved" | "denied";
  request_group: string | null;
  preference: "available" | "preferred" | "unavailable";
  created_at: string;
  // Weekly rows only (migration 48): the last date, inclusive, the row repeats
  // on. Null or absent: open-ended, as every row was before migration 48.
  repeat_until?: string | null;
  // Weekly rows only (migration 64): the first date the row applies. Null or
  // absent: schedule checks start it on the day it was saved, the person's own
  // calendar gives it no start.
  repeat_from?: string | null;
};

export type ShiftRequest = {
  id: number;
  shift_id: number;
  employee_id: string;
  type: "drop" | "pickup";
  status: "pending" | "approved" | "denied" | "cancelled";
  note: string | null;
  created_at: string;
};

export type ShiftType = {
  id: number;
  name: string;
  color: string;
  sort_order: number;
  active: boolean;
  default_start: string | null;
  default_end: string | null;
  // Does this kind of shift put someone behind the counter? Only in-store
  // types count toward store coverage (Catering, Marketing, Training, Concessions and Staff Meeting
  // do not). Optional because the column arrives in migration 24 — undefined
  // means the column is not there yet and should be read as true.
  in_store?: boolean | null;
  created_at: string;
};

// The store's normal opening hours for one weekday. One row per weekday, and a
// weekday with no row means "hours not set" rather than "closed".
export type StoreHours = {
  weekday: number; // 0 = Sunday .. 6 = Saturday, matching Date#getDay
  is_closed: boolean;
  opens: string | null; // "HH:MM:SS"
  closes: string | null;
  updated_at: string | null;
};

// One weekday of a store-hours season (migration 47, bj-finance #742): from
// effective_from it replaces the normal pattern's row for its weekday, until a
// later season's. Before the first season the normal pattern applies.
export type StoreHoursSeason = {
  effective_from: string; // "YYYY-MM-DD"
  weekday: number;
  name: string;
  is_closed: boolean;
  opens: string | null; // "HH:MM:SS"
  closes: string | null;
};

// A one-off override for a single date: a holiday closure, or special hours.
// Never changes the weekly pattern — delete the row and the date goes back to
// its normal weekday hours.
export type StoreHoursException = {
  date: string; // "YYYY-MM-DD"
  label: string | null;
  is_closed: boolean;
  opens: string | null; // "HH:MM:SS", when open on special hours
  closes: string | null;
  created_at: string | null;
};

export type Annotation = {
  id: number;
  title: string;
  message: string | null;
  start_date: string;
  end_date: string;
  color: string;
  business_closed: boolean;
  no_time_off: boolean;
  announcement: boolean;
  created_at: string;
};

// A message managers publish that every employee must acknowledge before
// clocking in. Title/body are immutable once published; retire instead.
export type ClockinReminder = {
  id: number;
  title: string;
  body: string;
  active: boolean;
  created_by: string | null;
  created_at: string;
  retired_at: string | null;
};

// The permanent signed record of one employee acknowledging one reminder.
export type ClockinReminderAck = {
  id: number;
  reminder_id: number;
  employee_id: string;
  acknowledged_at: string;
  title_snapshot: string;
  body_snapshot: string;
  user_agent: string | null;
};

// One staffing form submission (onboarding, reinvite, offboarding) and its
// ordered checklist. See lib/staffing/ and supabase/migration_44.sql.
export type LifecycleKind = "onboarding" | "reinvite" | "offboarding";
export type LifecycleStatus = "open" | "done" | "cancelled";
// auto = the app does it, in the request or from the five-minute check; worker =
// a system whose sign-in the agent Chrome holds, done and ticked by a manager
// while nothing runs these; manual = checklist.
export type StepMode = "auto" | "worker" | "manual";
export type StepStatus = "pending" | "running" | "done" | "failed" | "skipped";
// The outside systems a staffing request can be limited to (a worker step's
// `system` is one of them).
export type WorkerSystem = "square" | "slack" | "qbo" | "google";

export type StepDetail = {
  lines?: string[];
  link?: string | null;
  recipient?: string | null;
  reason?: string | null;
};

export type LifecycleStep = {
  id: number;
  lifecycle_id: number;
  key: string;
  seq: number;
  mode: StepMode;
  status: StepStatus;
  label: string;
  detail: StepDetail;
  // Worker contract (mode = "worker"); see supabase/migration_44.sql.
  system: WorkerSystem | null;
  action: string | null;
  payload: Record<string, unknown>;
  claimed_at: string | null;
  attempts: number;
  worker_log: string | null;
  result: string | null;
  completed_by: string | null;
  completed_at: string | null;
};

export type Lifecycle = {
  id: number;
  kind: LifecycleKind;
  employee_id: string | null;
  status: LifecycleStatus;
  form: Record<string, unknown>;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

export type LifecycleWithSteps = Lifecycle & { steps: LifecycleStep[] };

// One append-only entry in the write log for `time_entries` and `shifts`
// (migration 25). Written by the `audit_row_change` trigger, readable by
// managers, writable by nobody.
//
// The three actor columns answer "who" for the three kinds of writer this app
// has: a signed-in person through PostgREST (actor_uid + actor_role), a cron or
// catering job on the service-role key (actor_role = 'service_role', no uid),
// and somebody in the SQL editor (neither, so db_role is the only answer).
//
// before_image is null on INSERT and after_image is null on DELETE — a missing
// image and an empty row are different things.
export type RowAudit = {
  id: number;
  table_name: "time_entries" | "shifts" | string;
  row_id: number | null;
  op: "INSERT" | "UPDATE" | "DELETE";
  at: string;
  actor_uid: string | null;
  actor_role: string | null;
  db_role: string;
  before_image: Record<string, unknown> | null;
  after_image: Record<string, unknown> | null;
};
