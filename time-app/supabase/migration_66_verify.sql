-- ============================================================================
-- Withers Time, verification for migration 66 (utility_payments)
--
-- Run by hand against a database with migration 66 applied, or locally with
-- every other verify file: `npm run test:db`. Everything happens inside one
-- transaction that ends in ROLLBACK. A clean run ends with "migration 66
-- verified". Every figure and name below is invented.
--
-- WHAT IS CHECKED
--   1. A row must start waiting, add up, and be the bill's only live one.
--   2. A manager and an employee see nothing and approve nothing. An owner sees
--      the row, cannot write it directly, and approves it through the function.
--   3. A second approval changes nothing. A late one is refused.
--   4. The amounts, the approver and the order of the states cannot be changed,
--      and nothing goes from pressing to failed.
--   5. After a failure the bill can have a new row, waiting again.
-- ============================================================================

begin;

do $$
declare
  own uuid; mgr uuid; emp uuid; who uuid; other uuid;
  pay uuid; late uuid; bad text; n integer; r record; first_at timestamptz;
begin
  select id into own from public.profiles where role = 'owner' order by id limit 1;
  select id into other from public.profiles where role = 'owner' and id <> own order by id limit 1;
  select id into mgr from public.profiles where role = 'manager' order by id limit 1;
  select id into emp from public.profiles where role = 'employee' order by id limit 1;
  if own is null or other is null or mgr is null or emp is null then
    raise exception 'needs two owners, a manager and an employee';
  end if;

  insert into public.utility_payments (bill_key, payee, electric_cents, water_cents, total_cents, arrive_by, approve_by)
  values ('verify-66', 'Example Landlord', 10000, 2500, 12500, current_date + 14, current_date + 7) returning id into pay;
  insert into public.utility_payments (bill_key, payee, electric_cents, water_cents, total_cents, arrive_by, approve_by)
  values ('verify-66-late', 'Example Landlord', 10000, 2500, 12500, current_date + 1, current_date - 2) returning id into late;

  foreach bad in array array[
    '''verify-66'', ''X'', 1, 1, 2, current_date, current_date, ''waiting''',
    '''verify-66b'', ''X'', 1, 1, 3, current_date, current_date, ''waiting''',
    '''verify-66c'', ''X'', 1, 1, 2, current_date, current_date + 1, ''waiting''',
    '''verify-66d'', ''X'', 1, 1, 2, current_date, current_date, ''approved'''
  ] loop
    begin
      execute 'insert into public.utility_payments (bill_key, payee, electric_cents, water_cents, total_cents, arrive_by, approve_by, status) values (' || bad || ')';
      raise exception using errcode = 'ZZ001', message = '1: should be refused: ' || bad;
    exception when unique_violation or check_violation or raise_exception then null;
    end;
  end loop;

  foreach who in array array[mgr, emp] loop
    perform set_config('request.jwt.claims', json_build_object('sub', who, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select count(*) into n from public.utility_payments;
    if n <> 0 then raise exception '2: someone who is not an owner can read payments'; end if;
    begin
      perform public.approve_utility_payment(pay);
      raise exception using errcode = 'ZZ001', message = '2: someone who is not an owner approved a payment';
    exception when insufficient_privilege then null;
    end;
    reset role;
  end loop;

  perform set_config('request.jwt.claims', json_build_object('sub', own, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from public.utility_payments where id = pay;
  if n <> 1 then raise exception '2: an owner cannot read the payment'; end if;
  begin
    update public.utility_payments set status = 'approved', approved_by = own, approved_at = now() where id = pay;
    raise exception using errcode = 'ZZ001', message = '2: an owner wrote the row directly';
  exception when insufficient_privilege then null;
  end;
  select * into r from public.approve_utility_payment(pay);
  if r.status <> 'approved' or r.approved_by <> own then raise exception '2: the approval was not recorded'; end if;
  first_at := r.approved_at;
  begin
    perform public.approve_utility_payment(late);
    raise exception using errcode = 'ZZ001', message = '3: a late approval was taken';
  exception when raise_exception then null;
  end;
  select count(*) into n from public.approve_utility_payment(gen_random_uuid());
  if n <> 0 then raise exception '3: an unknown payment answered'; end if;
  reset role;

  perform set_config('request.jwt.claims', json_build_object('sub', other, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select * into r from public.approve_utility_payment(pay);
  if r.approved_by <> own or r.approved_at <> first_at then raise exception '3: a second approval replaced the first'; end if;
  reset role;
  perform set_config('request.jwt.claims', '', true);

  foreach bad in array array[
    'electric_cents = 9999, total_cents = 12499', 'payee = ''Someone else''', 'arrive_by = arrive_by + 1',
    'approved_at = approved_at + interval ''1 day''', 'status = ''waiting'', approved_by = null, approved_at = null',
    'status = ''pressing''', 'status = ''scheduled'''
  ] loop
    begin
      execute format('update public.utility_payments set %s where id = %L', bad, pay);
      raise exception using errcode = 'ZZ001', message = '4: should be refused: ' || bad;
    exception when raise_exception then null;
    end;
  end loop;
  begin
    delete from public.utility_payments where id = pay;
    raise exception using errcode = 'ZZ001', message = '4: a payment was deleted';
  exception when raise_exception then null;
  end;
  update public.utility_payments set status = 'entering' where id = pay;
  update public.utility_payments set status = 'pressing' where id = pay;
  begin
    update public.utility_payments set status = 'failed' where id = pay;
    raise exception using errcode = 'ZZ001', message = '4: a pressed payment became failed';
  exception when raise_exception then null;
  end;
  update public.utility_payments set status = 'unknown' where id = pay;
  update public.utility_payments set status = 'failed' where id = pay;

  insert into public.utility_payments (bill_key, payee, electric_cents, water_cents, total_cents, arrive_by, approve_by)
  values ('verify-66', 'Example Landlord', 10000, 2500, 12500, current_date + 14, current_date + 7);

  raise notice 'migration 66 verified';
end
$$;

rollback;
