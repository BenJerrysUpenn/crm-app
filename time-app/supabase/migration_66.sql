-- ============================================================================
-- Withers Time, migration 66: utility_payments, one owner-approved payment per
-- landlord water and electric bill
-- Run once, after migration_65.sql. Safe to re-run. Additive only. Apply it
-- BEFORE the app that reads it deploys.
--
-- VERIFY. supabase/migration_66_verify.sql. ROLLBACK. supabase/migration_66_down.sql.
--
-- WHY (the owner, 2026-12-28). The bill email's result to the owner carries an
-- approve link, "and build the code to use that approval".
--
-- WHO WRITES WHAT
--   the bill job (withers-ventures-home agent-chrome/utility_worker.py, as the
--     database owner; not built yet) adds a row in 'waiting' for a bill it has
--     checked, and moves it after it is approved;
--   an owner approves it, only through approve_utility_payment(). There is no
--     insert, update or delete policy, so nobody approves by writing the row.
--
-- THE STATES
--   waiting     emailed, not approved. Nothing is paid.
--   approved    an owner approved exactly this payee, amount and date.
--   entering    the job is entering the bill in QuickBooks. Nothing is sent yet.
--   pressing    written BEFORE the one press that schedules the payment.
--   scheduled   QuickBooks shows the payment.
--   unknown     the press was made and QuickBooks did not confirm it: a person
--               checks QuickBooks, and only then is it scheduled or failed.
--   failed      nothing was sent: it stopped before the press, or a person
--               looked in QuickBooks after an unknown one and found no payment.
--   cancelled   never approved, and no longer wanted (paid by hand, replaced).
-- Nothing leaves pressing except to scheduled or unknown, so a payment that may
-- have gone out is never tried again. failed and cancelled are over: trying
-- again is a new row, with its own link and its own approval.
--
-- This repo is public: no payee, amount or bank detail is written here.
-- ============================================================================

begin;

create table if not exists public.utility_payments (
  -- Also the approve link's address, so it must not be guessable.
  id             uuid        primary key default gen_random_uuid(),
  -- The bill's invoice numbers.
  bill_key       text        not null check (btrim(bill_key) <> ''),
  payee          text        not null check (btrim(payee) <> ''),
  electric_cents integer     not null check (electric_cents >= 0),
  water_cents    integer     not null check (water_cents >= 0),
  total_cents    integer     not null,
  arrive_by      date        not null,
  -- The last day an approval still gets the money there by arrive_by.
  approve_by     date        not null,
  status         text        not null default 'waiting',
  approved_by    uuid        references public.profiles (id) on delete restrict,
  approved_at    timestamptz,
  outcome        text,
  outcome_at     timestamptz,
  created_at     timestamptz not null default now(),
  constraint utility_payments_total_check
    check (total_cents > 0 and total_cents = electric_cents + water_cents),
  constraint utility_payments_dates_check check (approve_by <= arrive_by),
  constraint utility_payments_status_check
    check (status in ('waiting', 'approved', 'entering', 'pressing', 'scheduled',
                      'unknown', 'failed', 'cancelled')),
  constraint utility_payments_approval_check
    check ((approved_by is null) = (approved_at is null)
           and (approved_by is null) = (status in ('waiting', 'cancelled')))
);

-- One live payment per bill.
create unique index if not exists utility_payments_live_bill
  on public.utility_payments (bill_key) where status not in ('failed', 'cancelled');

alter table public.utility_payments enable row level security;
drop policy if exists utility_payments_owner_select on public.utility_payments;
create policy utility_payments_owner_select on public.utility_payments for select to authenticated
  using ((select public.is_owner()));
revoke all on public.utility_payments from anon, authenticated;
grant select on public.utility_payments to authenticated;

create or replace function public.guard_utility_payment()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.status <> 'waiting' then
      raise exception 'A utility payment starts waiting for approval, not %.', new.status;
    end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    raise exception 'A utility payment is kept, never deleted.';
  end if;

  if (new.id, new.bill_key, new.payee, new.electric_cents, new.water_cents, new.total_cents,
      new.arrive_by, new.approve_by, new.created_at)
     is distinct from
     (old.id, old.bill_key, old.payee, old.electric_cents, old.water_cents, old.total_cents,
      old.arrive_by, old.approve_by, old.created_at) then
    raise exception 'What a utility payment pays, to whom and when cannot change.';
  end if;
  if old.approved_by is not null
     and (new.approved_by, new.approved_at) is distinct from (old.approved_by, old.approved_at) then
    raise exception 'Who approved a utility payment, and when, cannot change.';
  end if;
  if new.status is distinct from old.status
     and (old.status, new.status) not in (
       ('waiting', 'approved'), ('waiting', 'cancelled'),
       ('approved', 'entering'), ('approved', 'failed'),
       ('entering', 'pressing'), ('entering', 'failed'),
       ('pressing', 'scheduled'), ('pressing', 'unknown'),
       ('unknown', 'scheduled'), ('unknown', 'failed')) then
    raise exception 'A utility payment that is % cannot become %.', old.status, new.status;
  end if;
  return new;
end;
$$;
revoke execute on function public.guard_utility_payment() from public, anon, authenticated, service_role;

drop trigger if exists utility_payments_guard on public.utility_payments;
create trigger utility_payments_guard
  before insert or update or delete on public.utility_payments
  for each row execute function public.guard_utility_payment();

-- The approval. Pressing the link twice answers with the row as it is, so a
-- repeat never approves again and never reads as an error.
create or replace function public.approve_utility_payment(p_id uuid)
returns setof public.utility_payments
language plpgsql
security definer set search_path = public
as $$
declare
  v_row public.utility_payments;
begin
  if not public.is_owner() then
    raise exception 'Only an owner can approve a payment.' using errcode = 'insufficient_privilege';
  end if;
  select * into v_row from public.utility_payments where id = p_id for update;
  if not found then
    return;
  end if;
  if v_row.status = 'waiting' then
    if (now() at time zone 'America/New_York')::date > v_row.approve_by then
      raise exception 'It is too late for this payment to arrive on time. Nothing was approved. Pay this bill by hand.';
    end if;
    update public.utility_payments
       set status = 'approved', approved_by = auth.uid(), approved_at = now()
     where id = p_id
     returning * into v_row;
  end if;
  return next v_row;
end;
$$;
revoke execute on function public.approve_utility_payment(uuid) from public, anon, service_role;
grant execute on function public.approve_utility_payment(uuid) to authenticated;

commit;
