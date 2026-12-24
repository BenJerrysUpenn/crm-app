-- ============================================================================
-- Withers Time, verification for migration 63 ("Uber or Lyft (I paid)", a ride
-- a staff member paid for themselves)
--
-- Run by hand against a database with migration 63 applied, or locally with
-- every other verify file: `npm run test:db`. Everything happens inside one
-- transaction that ends in ROLLBACK. It needs one employee and one manager on
-- the roster in public.profiles; it makes its own deal (id 990000401). A clean
-- run ends with "migration 63 verified".
--
-- WHAT IS CHECKED
--   1. A staff member's own ride, on an errand or a Catering Event, is stored
--      as a ride with its fare and 0 miles: the deal's miles never reach it.
--      Their car trip to the same event is still the deal's miles.
--   2. Refused: a ride with no Receipt, no fare, miles, tolls or parking; a
--      fare on a trip that is not a ride.
--   3. Once Approved the payable view pays the fare and nothing else, also on
--      a date with no Mileage rate; a car trip pays what it did before.
--   4. An Approver's Adjustment changes the fare and is recorded; a Mileage
--      Adjustment on a ride is refused; the staff member cannot change the
--      fare of an Approved ride.
-- ============================================================================

begin;

do $$
declare
  emp     uuid;
  mgr     uuid;
  d_event bigint := 990000401;  -- no quote; 10 round-trip miles
  t_err   bigint;
  t_event bigint;
  t_old   bigint;
  t_car   bigint;
  receipt text[];
  bad     text;
  refused boolean;
  seen    timestamptz;
  r       record;
begin
  select id into emp from public.profiles where role = 'employee' and active order by created_at limit 1;
  select id into mgr from public.profiles where role = 'manager' and active order by created_at limit 1;
  if emp is null or mgr is null then raise exception 'need one employee and one manager on the roster to run this file'; end if;
  receipt := array[emp::text || '/receipts/1-ride.jpg'];
  insert into public.deals (id, created_at, updated_at, round_trip_miles) values (d_event, '2026-10-22', '2026-10-22', 10);

  -- ---- 1. a ride is stored as sent; a car trip still follows the deal --------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', emp::text, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into public.travel_reimbursements (profile_id, reason_kind, reason_note, trip_date, mileage_mode, miles, ride_fare_cents, receipt_paths)
  values (emp, 'errands', 'Restaurant Depot', '2026-10-22', 'ride', 0, 1834, receipt) returning id into t_err;
  insert into public.travel_reimbursements (profile_id, reason_kind, deal_id, event_label, trip_date, mileage_mode, miles, ride_fare_cents, receipt_paths)
  values (emp, 'catering_event', d_event, 'Ride event', '2026-10-22', 'ride', 0, 2450, receipt) returning id into t_event;
  insert into public.travel_reimbursements (profile_id, reason_kind, reason_note, trip_date, mileage_mode, miles, ride_fare_cents, receipt_paths)
  values (emp, 'errands', 'Before any rate', '1990-01-02', 'ride', 0, 900, receipt) returning id into t_old;
  insert into public.travel_reimbursements (profile_id, reason_kind, deal_id, event_label, trip_date, mileage_mode, miles, tolls_cents)
  values (emp, 'catering_event', d_event, 'Ride event', '2026-10-22', 'typed', 99, 450) returning id into t_car;

  for r in select * from public.travel_reimbursements where id in (t_err, t_event, t_old) loop
    if r.mileage_mode <> 'ride' or r.miles <> 0 or r.ride_fare_cents not in (1834, 2450, 900) then
      raise exception 'ride % stored as % % mi, fare %', r.id, r.mileage_mode, r.miles, r.ride_fare_cents;
    end if;
  end loop;
  select * into r from public.travel_reimbursements where id = t_car;
  if r.mileage_mode <> 'deal' or r.miles <> 10 or r.ride_fare_cents <> 0 then
    raise exception 'car trip stored as % % mi, fare %', r.mileage_mode, r.miles, r.ride_fare_cents;
  end if;

  -- ---- 2. what a ride may not be ----------------------------------------------------------------
  foreach bad in array array[
    'mileage_mode = ''ride'', receipt_paths = ''{}''',
    'ride_fare_cents = 0',
    'ride_fare_cents = -5',
    'miles = 3',
    'tolls_cents = 100',
    'parking_cents = 100'
  ] loop
    begin
      execute format('update public.travel_reimbursements set %s where id = %s', bad, t_err);
      refused := false;
    exception when check_violation then refused := true;
    end;
    if not refused then raise exception 'a ride was stored with %', bad; end if;
  end loop;
  begin
    insert into public.travel_reimbursements (profile_id, reason_kind, reason_note, trip_date, mileage_mode, miles, ride_fare_cents, receipt_paths)
    values (emp, 'errands', 'Depot', '2026-10-22', 'typed', 5, 1200, receipt);
    refused := false;
  exception when check_violation then refused := true;
  end;
  if not refused then raise exception 'a fare was stored on a trip that is not a ride'; end if;
  -- The staff member retypes the fare while it is Submitted.
  update public.travel_reimbursements set ride_fare_cents = 1900 where id = t_err;
  reset role;

  -- ---- 3. approved and paid ---------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', mgr::text, 'role', 'authenticated')::text, true);
  set local role authenticated;
  update public.travel_reimbursements set status = 'approved', decided_by = mgr, decided_at = now() where id in (t_err, t_event, t_old, t_car);
  reset role;
  for r in select p.*, x.want from public.travel_reimbursements_payable p
             join (values (t_err, 1900), (t_event, 2450), (t_old, 900)) as x(id, want) on x.id = p.id loop
    if r.total_cents is distinct from r.want or r.ride_fare_cents <> r.want or r.mileage_cents is distinct from 0 then
      raise exception 'ride % pays % (mileage %, fare %), not %', r.id, r.total_cents, r.mileage_cents, r.ride_fare_cents, r.want;
    end if;
  end loop;
  if (select count(*) from public.travel_reimbursements_payable where id in (t_err, t_event, t_old)) <> 3 then
    raise exception 'an Approved ride is missing from the payable view';
  end if;
  select * into r from public.travel_reimbursements_payable where id = t_car;
  if r.mileage_cents <> 760 or r.total_cents <> 1210 or r.ride_fare_cents <> 0 then
    raise exception 'car trip pays % (mileage %), not 760 + 450 = 1210', r.total_cents, r.mileage_cents;
  end if;

  -- ---- 4. Adjustments, and the lock -------------------------------------------------------------
  select updated_at into seen from public.travel_reimbursements where id = t_event;
  set local role authenticated;
  if public.adjust_travel_reimbursement(t_event, seen, 'ride_fare', 2450, 2000, 'Tip not covered', 'adjustments/x/1.png') is null then
    raise exception 'the fare Adjustment wrote nothing';
  end if;
  -- A ride has no mileage for an Approver to adjust.
  select updated_at into seen from public.travel_reimbursements where id = t_event;
  begin
    perform public.adjust_travel_reimbursement(t_event, seen, 'mileage', 0, 500, 'Miles', 'adjustments/x/2.png');
    refused := false;
  exception when check_violation then refused := true;
  end;
  if not refused then raise exception 'a Mileage Adjustment was stored on a ride'; end if;
  reset role;
  if (select total_cents from public.travel_reimbursements_payable where id = t_event) <> 2000 then
    raise exception 'the adjusted fare is not what is paid';
  end if;
  if not exists (select 1 from public.travel_reimbursement_adjustments
                  where reimbursement_id = t_event and field = 'ride_fare' and old_cents = 2450 and new_cents = 2000) then
    raise exception 'the fare Adjustment was not recorded';
  end if;
  -- The guard itself, past Row Level Security: the staff member's own claims, as the table's owner.
  perform set_config('request.jwt.claims', json_build_object('sub', emp::text, 'role', 'authenticated')::text, true);
  begin
    update public.travel_reimbursements set ride_fare_cents = 9900 where id = t_event;
    refused := false;
  exception when raise_exception then refused := true;
  end;
  if not refused then raise exception 'a staff member changed the fare of an Approved ride'; end if;
  perform set_config('request.jwt.claims', '', true);

  raise notice 'migration 63 verified';
end $$;

rollback;
