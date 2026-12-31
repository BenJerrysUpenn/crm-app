-- ============================================================================
-- Withers Time, migration 67: receipt reminders in Slack
-- Run once, after migration_66.sql. Safe to re-run. Additive only. Until it is
-- applied the Team page's Has a car box is greyed out and the job posts nothing.
--
-- VERIFY. supabase/migration_67_verify.sql. ROLLBACK. supabase/migration_67_down.sql.
--
-- WHY (the owner, 2026-12-30, withers-ventures-home #994). After a catering
-- event, whoever worked it and has a car is asked for their mileage form.
-- When a charge on a manager's card reaches the books, its holder is asked for
-- the receipt. A 5-minute job on bj-box posts both (time-app
-- lib/receiptReminders, scripts/receipt-reminders.ts at the crm-app root).
--
-- WHAT THIS ADDS
--   1. profiles.has_car: true is asked for mileage after an event they worked;
--      false and null (not known) are not. Set on the Team page.
--   2. profiles.company_card4: the last 4 digits of the business card in this
--      person's name. A charge on it asks them; a charge on a card nobody holds
--      asks every manager on the schedule.
--   3. receipt_charges: card charges waiting on a receipt, written by the daily
--      bookkeeping pass (bj-finance modules/receipt_asks.py). resolved_at is set
--      when the books stop waiting, however the receipt came.
--   4. receipt_reminders: one row per Slack post. subject_key is unique and the
--      row is written BEFORE the post, so nothing is posted twice. Its life:
--        followup_outcome null -> sending -> sent | failed
--                              -> not_needed (settled or answered first)
--                              -> expired (the job was off too long)
--        closed_at + closed_how: 'settled' (form, ride record or receipt),
--          or 'expired' (KEEP_OPEN_DAYS passed; the owner's email has it).
--      An answer in the thread (replied_at) stops the follow-up. It does not
--      close the row: the owner's email shows it once (owner_listed_at).
--   5. receipt_reminder_files: photos posted in those threads, recorded so
--      each is sent on to receipts@.
--
-- WHO MAY TOUCH THEM. The two jobs' direct Postgres connections and the
-- service role. RLS is on and there are no policies.
--
-- This repo is public: no name, card number or charge is written here.
-- ============================================================================

begin;

alter table public.profiles add column if not exists has_car boolean;
comment on column public.profiles.has_car is
  'Has a car they drive to catering events: asked for a mileage form after one. Null = not known, not asked. Migration 67.';

alter table public.profiles add column if not exists company_card4 text;
comment on column public.profiles.company_card4 is
  'Last 4 digits of the business card in this person''s name; its charges ask them for the receipt. Migration 67.';
alter table public.profiles drop constraint if exists profiles_company_card4_check;
alter table public.profiles add constraint profiles_company_card4_check
  check (company_card4 is null or company_card4 ~ '^[0-9]{4}$');
create unique index if not exists profiles_company_card4_key
  on public.profiles (company_card4) where company_card4 is not null;

-- Without this a signed-in person could set both on their own row, and take a
-- card's receipt asks away from the managers. Migration 45's function with the
-- two columns added and nothing else changed; its trigger keeps firing.
create or replace function public.guard_payroll_profile_columns()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if (new.qbo_employee_id is distinct from old.qbo_employee_id
      or new.pay_type is distinct from old.pay_type
      or new.role is distinct from old.role
      or new.hourly_rate is distinct from old.hourly_rate
      or new.active is distinct from old.active
      or new.is_overhead is distinct from old.is_overhead
      or new.has_car is distinct from old.has_car
      or new.company_card4 is distinct from old.company_card4)
     and auth.uid() is not null
     and not (select public.is_manager()) then
    raise exception 'Only a manager may change role, qbo_employee_id, pay_type, hourly_rate, active, is_overhead, has_car or company_card4'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;

comment on function public.guard_payroll_profile_columns() is
  'BEFORE UPDATE on profiles: only a manager (or a server context with no auth.uid()) may change role, qbo_employee_id, pay_type, hourly_rate, active, is_overhead, has_car or company_card4. Migrations 26, 28, 45 and 67.';

-- Trigger-only, as in migrations 26, 28 and 45.
revoke execute on function public.guard_payroll_profile_columns() from public, anon, authenticated, service_role;

create table if not exists public.receipt_reminders (
  id               bigint generated always as identity primary key,
  kind             text        not null,
  -- 'mileage:<profile id>:<event date>' or 'card:<first charge key>'.
  subject_key      text        not null,
  -- Mileage only: the day, and the deals the person worked on it.
  event_date       date,
  deal_ids         bigint[]    not null default '{}',
  -- What the owner's email calls it.
  label            text        not null,
  -- Who was asked, and their Slack ids in the same order ('' = not matched).
  profile_ids      uuid[]      not null,
  slack_user_ids   text[]      not null,
  channel_id       text        not null,
  post_ts          text,
  claimed_at       timestamptz not null default now(),
  posted_at        timestamptz,
  followup_outcome text,
  followup_ts      text,
  followup_at      timestamptz,
  -- The latest answer a person typed in the thread.
  replied_at       timestamptz,
  reply_by         text,
  reply_text       text,
  owner_listed_at  timestamptz,
  closed_at        timestamptz,
  closed_how       text,
  constraint receipt_reminders_subject_key unique (subject_key),
  constraint receipt_reminders_kind_check check (kind in ('mileage', 'card')),
  constraint receipt_reminders_mileage_check
    check ((kind = 'mileage') = (event_date is not null) and (kind = 'mileage') = (cardinality(deal_ids) > 0)),
  constraint receipt_reminders_followup_check
    check (followup_outcome is null or followup_outcome in ('sending', 'sent', 'not_needed', 'expired', 'failed')),
  constraint receipt_reminders_closed_check
    check ((closed_at is null) = (closed_how is null) and (closed_how is null or closed_how in ('settled', 'expired'))),
  constraint receipt_reminders_people_check
    check (cardinality(profile_ids) >= 1 and cardinality(profile_ids) = cardinality(slack_user_ids))
);
create index if not exists receipt_reminders_open_idx on public.receipt_reminders (claimed_at) where closed_at is null;

create table if not exists public.receipt_charges (
  -- bj-finance's own key for the bank line.
  charge_key    text        primary key,
  card4         text        not null check (card4 ~ '^[0-9]{4}$'),
  charged_on    date        not null,
  merchant      text        not null,
  amount_cents  integer     not null check (amount_cents > 0),
  first_seen_at timestamptz not null default now(),
  resolved_at   timestamptz,
  reminder_id   bigint      references public.receipt_reminders (id) on delete set null
);
create index if not exists receipt_charges_open_idx on public.receipt_charges (first_seen_at) where resolved_at is null;

create table if not exists public.receipt_reminder_files (
  slack_file_id text        primary key,
  reminder_id   bigint      not null references public.receipt_reminders (id) on delete cascade,
  -- 'sending' is written before the email, so two ticks never both send it. An
  -- email that fails or gets no answer drops the row and is sent again.
  outcome       text        not null default 'sending' check (outcome in ('sending', 'sent', 'unreadable')),
  created_at    timestamptz not null default now()
);

alter table public.receipt_reminders enable row level security;
alter table public.receipt_charges enable row level security;
alter table public.receipt_reminder_files enable row level security;
revoke all on public.receipt_reminders, public.receipt_charges, public.receipt_reminder_files from anon, authenticated;

commit;
