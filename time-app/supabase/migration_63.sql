-- ============================================================================
-- Withers Time, migration 63: "Uber or Lyft (I paid)", a ride a staff member
-- paid for themselves
-- Run once in the Supabase SQL editor, after migration_62.sql and BEFORE the
-- app that ships this file deploys. Safe to re-run.
--
-- VERIFY. supabase/migration_63_verify.sql. ROLLBACK. supabase/migration_63_down.sql.
--
-- APPLY ORDER. This file FIRST, then deploy the time app.
--   * Old code, new database: nothing changes. No old form sends a ride, and
--     every row carries a fare of 0.
--   * New code, old database: every Travel Reimbursement is refused, because
--     the app writes ride_fare_cents, which is not there.
--
-- WHY (the owner, 2026-12-24). A ride strictly for business that a staff
-- member paid for personally is paid back, with its receipt. It is a just in
-- case: the people who order rides have a company card, and a ride on that
-- card is still a Lyft ride report, which pays nothing.
--
-- WHAT THIS CHANGES
--   1. ride_fare_cents on travel_reimbursements, 0 for everything but a ride.
--   2. mileage_mode 'ride', on either Reason: a fare, at least one Receipt,
--      and no miles, tolls, parking or Mileage Adjustment.
--   3. The deal-miles trigger (migration 58) leaves a ride alone; every other
--      staff trip to a Catering Event is still paid on the deal's miles.
--   4. The guard (migrations 37, 42) treats the fare as an amount: once
--      submitted, only an Approver's Adjustment changes it, and an Approved
--      fare is locked like tolls and parking.
--   5. An Adjustment can change the fare (field 'ride_fare').
--   6. travel_reimbursements_payable (migration 49) adds the fare to
--      total_cents and lists it last, as ride_fare_cents. A ride's mileage is
--      0 whether or not a Mileage rate covers its date. No other row's
--      amounts change.
-- ============================================================================

begin;

-- ---------- 1. the fare ---------------------------------------------------------------------
alter table public.travel_reimbursements add column if not exists ride_fare_cents integer not null default 0;

-- ---------- 2. mileage_mode 'ride' -----------------------------------------------------------
alter table public.travel_reimbursements drop constraint if exists travel_reimbursements_mileage_check;
alter table public.travel_reimbursements add constraint travel_reimbursements_mileage_check
  check (mileage_mode in ('typed', 'destinations', 'deal', 'ride')
     and miles >= 0 and miles <= 2000
     and (mileage_mode <> 'destinations'
          or (jsonb_typeof(stops) = 'array' and jsonb_array_length(stops) > 0
              and start_at_store is not null and end_at_store is not null
              -- Two points at least: with neither end at the store, two stops.
              and jsonb_array_length(stops) + start_at_store::int + end_at_store::int >= 2))
     and (mileage_mode <> 'deal'
          or (reason_kind = 'catering_event' and stops is null and route_legs is null
              and start_at_store is null and end_at_store is null)));

alter table public.travel_reimbursements drop constraint if exists travel_reimbursements_ride_check;
alter table public.travel_reimbursements add constraint travel_reimbursements_ride_check
  check (case when mileage_mode = 'ride'
              then ride_fare_cents > 0 and cardinality(receipt_paths) > 0
                   and miles = 0 and tolls_cents = 0 and parking_cents = 0 and mileage_cents_override is null
                   and stops is null and route_legs is null and start_at_store is null and end_at_store is null
              else ride_fare_cents = 0 end);

alter table public.travel_reimbursements drop constraint if exists travel_reimbursements_amounts_check;
alter table public.travel_reimbursements add constraint travel_reimbursements_amounts_check
  check (tolls_cents >= 0 and parking_cents >= 0
     and (mileage_cents_override is null or mileage_cents_override >= 0)
     and (miles > 0 or tolls_cents > 0 or parking_cents > 0 or coalesce(mileage_cents_override, 0) > 0
          or mileage_mode in ('deal', 'ride')));

-- ---------- 3. the deal's miles are not for a ride --------------------------------------------
create or replace function public.travel_reimbursement_deal_miles()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_miles double precision;
begin
  if new.reason_kind <> 'catering_event' then
    return new;
  end if;
  -- Only a trip not yet Approved before this write: Approved is locked and
  -- Paid is final (migration 37's guard).
  if tg_op = 'UPDATE' and old.status not in ('submitted', 'rejected') then
    return new;
  end if;

  -- A staff member's own Catering Event trip is always the deal's round trip,
  -- unless they paid for an Uber or Lyft: a ride has a fare and no miles.
  if v_uid is not null and v_uid = new.profile_id and new.mileage_mode <> 'ride' then
    new.mileage_mode := 'deal';
  end if;

  if new.mileage_mode = 'deal' then
    select d.round_trip_miles::double precision into v_miles from public.deals d where d.id = new.deal_id;
    new.miles := case when v_miles > 0 then round(v_miles::numeric, 1) else 0 end;
    new.stops := null;
    new.start_at_store := null;
    new.end_at_store := null;
    new.route_legs := null;
  end if;
  return new;
end;
$$;

revoke execute on function public.travel_reimbursement_deal_miles() from public, anon, authenticated, service_role;

-- ---------- 4. the guard: the fare is an amount -----------------------------------------------
-- Migration 42's text, with ride_fare_cents beside tolls_cents and
-- parking_cents and nothing else changed.
create or replace function public.guard_travel_reimbursement()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  v_uid           uuid := auth.uid();
  v_actor_manager boolean := false;
  v_actor_owner   boolean := false;
  v_subject_owner boolean;
  v_subject_mgr   boolean;
begin
  if v_uid is not null then
    select p.role in ('manager', 'owner'), p.role in ('manager', 'owner') and not p.active
      into v_actor_manager, v_actor_owner
      from public.profiles p where p.id = v_uid;
    v_actor_manager := coalesce(v_actor_manager, false);
    v_actor_owner := coalesce(v_actor_owner, false);
  end if;

  if tg_op = 'DELETE' then
    if old.status not in ('submitted', 'rejected') then
      raise exception 'A % Travel Reimbursement cannot be deleted.', old.status;
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'submitted' then
      raise exception 'A new Travel Reimbursement is Submitted.';
    end if;
    if new.decided_by is not null or new.decided_at is not null or new.paid_on is not null
       or new.paid_by is not null or new.receipts_emailed_at is not null or new.mileage_cents_override is not null then
      raise exception 'A new Travel Reimbursement carries no decision, payment or Adjustment.';
    end if;
    new.submitted_at := now();
    new.updated_at := now();
    return new;
  end if;

  -- UPDATE
  if old.status in ('paid', 'paid_outside_payroll') then
    raise exception 'Travel Reimbursement % is Paid; Paid is final.', old.id;
  end if;
  if new.profile_id <> old.profile_id then
    raise exception 'A Travel Reimbursement cannot change hands.';
  end if;
  select p.role in ('manager', 'owner') and not p.active, p.role in ('manager', 'owner') and p.active
    into v_subject_owner, v_subject_mgr
    from public.profiles p where p.id = new.profile_id;
  v_subject_owner := coalesce(v_subject_owner, false);
  v_subject_mgr := coalesce(v_subject_mgr, false);

  -- The staff member themselves (not acting as an Approver) changes content
  -- and resubmits; never a decision or a payment.
  if v_uid is not null and v_uid = new.profile_id and not v_actor_manager then
    if new.decided_by is distinct from old.decided_by or new.paid_on is distinct from old.paid_on
       or new.paid_by is distinct from old.paid_by or new.receipts_emailed_at is distinct from old.receipts_emailed_at then
      raise exception 'Only an Approver decides or pays a Travel Reimbursement.';
    end if;
  end if;

  -- The amounts an Adjustment changes. The staff member's own edit while
  -- Submitted or Rejected may retype tolls, parking and a ride's fare and drops a Mileage
  -- Adjustment (back to null). Any other change to them is an Adjustment: on
  -- a Submitted or Approved one, leaving its status, by an Approver who may
  -- decide it; a non-owner manager's only by an owner (rulings 28, 29).
  if v_uid is not null
     and (new.tolls_cents, new.parking_cents, new.ride_fare_cents, new.mileage_cents_override)
         is distinct from (old.tolls_cents, old.parking_cents, old.ride_fare_cents, old.mileage_cents_override)
     and not (v_uid = new.profile_id and old.status in ('submitted', 'rejected')
              and (new.mileage_cents_override is null
                   or new.mileage_cents_override is not distinct from old.mileage_cents_override)) then
    if new.status <> old.status or old.status not in ('submitted', 'approved') then
      raise exception 'An Adjustment can only be made while a Travel Reimbursement is Submitted or Approved.';
    end if;
    if not v_actor_manager then
      raise exception 'Only an Approver (a manager or owner) can make an Adjustment.';
    end if;
    if v_subject_mgr and not v_actor_owner then
      if v_uid = new.profile_id then
        raise exception 'A manager cannot adjust their own Travel Reimbursement; an owner decides it.';
      end if;
      raise exception 'A manager''s Travel Reimbursement is adjusted by an owner, not another manager.';
    end if;
  end if;

  if new.status <> old.status then
    if (old.status, new.status) not in (
         ('submitted', 'approved'), ('submitted', 'rejected'), ('rejected', 'submitted'),
         ('approved', 'submitted'), ('approved', 'paid'), ('approved', 'paid_outside_payroll')) then
      raise exception 'A Travel Reimbursement cannot go from % to %.', old.status, new.status;
    end if;
    -- A decision, or sending an Approved one back: an Approver who may decide it.
    -- A non-owner manager's is decided by an owner only (ruling 28).
    if new.status in ('approved', 'rejected') or (old.status = 'approved' and new.status = 'submitted') then
      if v_uid is not null then
        if not v_actor_manager then
          raise exception 'Only an Approver (a manager or owner) can do that.';
        end if;
        if v_subject_mgr and not v_actor_owner then
          if v_uid = new.profile_id then
            raise exception 'A manager cannot decide their own Travel Reimbursement; an owner decides it.';
          end if;
          raise exception 'A manager''s Travel Reimbursement is decided by an owner, not another manager.';
        end if;
      end if;
    end if;
    if new.status = 'paid' and v_subject_owner then
      raise exception 'An owner''s Travel Reimbursement is paid outside payroll, not on the pay table.';
    end if;
    if new.status = 'paid_outside_payroll' then
      if not v_subject_owner then
        raise exception 'Only an owner''s Travel Reimbursement is paid outside payroll.';
      end if;
      if v_uid is not null and not v_actor_owner then
        raise exception 'Only an owner can mark a Travel Reimbursement Paid outside payroll.';
      end if;
    end if;
    if new.status = 'submitted' then
      new.submitted_at := now();
    end if;
  elsif old.status = 'approved' then
    -- Approved is locked: only an Adjustment's amounts and the receipts@ stamp move.
    if (new.reason_kind, new.deal_id, new.event_label, new.event_date, new.reason_note, new.trip_date,
        new.mileage_mode, new.miles, new.stops, new.start_at_store, new.end_at_store, new.route_legs, new.receipt_paths,
        new.no_receipt_confirmed)
       is distinct from
       (old.reason_kind, old.deal_id, old.event_label, old.event_date, old.reason_note, old.trip_date,
        old.mileage_mode, old.miles, old.stops, old.start_at_store, old.end_at_store, old.route_legs, old.receipt_paths,
        old.no_receipt_confirmed) then
      raise exception 'An Approved Travel Reimbursement is locked. An Approver can send it back to Submitted first.';
    end if;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

revoke execute on function public.guard_travel_reimbursement() from public, anon, authenticated, service_role;

-- ---------- 5. an Adjustment to the fare --------------------------------------------------------
alter table public.travel_reimbursement_adjustments drop constraint if exists travel_reimbursement_adjustments_field_check;
alter table public.travel_reimbursement_adjustments add constraint travel_reimbursement_adjustments_field_check
  check (field in ('mileage', 'tolls', 'parking', 'ride_fare'));

create or replace function public.adjust_travel_reimbursement(
  p_id bigint, p_seen_updated_at timestamptz, p_field text,
  p_old_cents integer, p_new_cents integer, p_note text, p_evidence_path text)
returns jsonb
language plpgsql
security invoker set search_path = public
as $$
declare
  v_row public.travel_reimbursements;
  v_adj public.travel_reimbursement_adjustments;
begin
  update public.travel_reimbursements r
     set mileage_cents_override = case when p_field = 'mileage' then p_new_cents else r.mileage_cents_override end,
         tolls_cents            = case when p_field = 'tolls'   then p_new_cents else r.tolls_cents end,
         parking_cents          = case when p_field = 'parking' then p_new_cents else r.parking_cents end,
         ride_fare_cents        = case when p_field = 'ride_fare' then p_new_cents else r.ride_fare_cents end
   where r.id = p_id and r.updated_at = p_seen_updated_at
  returning r.* into v_row;
  if not found then
    return null;
  end if;
  insert into public.travel_reimbursement_adjustments (reimbursement_id, field, old_cents, new_cents, note, evidence_path, adjusted_by)
  values (p_id, p_field, p_old_cents, p_new_cents, p_note, p_evidence_path, auth.uid())
  returning * into v_adj;
  return jsonb_build_object('reimbursement', to_jsonb(v_row), 'adjustment', to_jsonb(v_adj));
end;
$$;

-- ---------- 6. the payable view ---------------------------------------------------------------
create or replace view public.travel_reimbursements_payable as
select r.id,
       r.profile_id,
       p.qbo_employee_id,
       p.full_name,
       r.trip_date,
       r.miles,
       pay.cents_per_mile,
       case when r.mileage_mode = 'ride' then 0
            else coalesce(r.mileage_cents_override, round(r.miles * pay.cents_per_mile)::integer) end as mileage_cents,
       r.tolls_cents,
       r.parking_cents,
       case when r.mileage_mode = 'ride' then 0
            else coalesce(r.mileage_cents_override, round(r.miles * pay.cents_per_mile)::integer) end
         + r.tolls_cents + r.parking_cents + r.ride_fare_cents as total_cents,
       r.decided_at as approved_at,
       r.ride_fare_cents
  from public.travel_reimbursements r
  join public.profiles p on p.id = r.profile_id
  left join lateral (
    select m.cents_per_mile
      from public.mileage_rates m
     where m.starts_on <= r.trip_date
     order by m.starts_on desc
     limit 1
  ) irs on true
  left join lateral (
    select c.cap_cents_per_mile
      from public.deal_mileage_cap(r.deal_id) c
     where r.reason_kind = 'catering_event'
  ) cap on true
  cross join lateral (
    select (case
              when cap.cap_cents_per_mile is not null and irs.cents_per_mile is not null
              then least(irs.cents_per_mile, cap.cap_cents_per_mile)
              else irs.cents_per_mile
            end)::numeric(6, 2) as cents_per_mile
  ) pay
 where r.status = 'approved'
   and not (p.role in ('manager', 'owner') and p.active = false);

revoke all on public.travel_reimbursements_payable from public, anon, authenticated;

commit;
