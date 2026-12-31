-- ============================================================================
-- Withers Time, verification for migration 67 (receipt reminders in Slack)
--
-- Run by hand against a database with migration 67 applied, or locally with
-- every other verify file: `npm run test:db`. Everything happens inside one
-- transaction that ends in ROLLBACK. It needs two people in public.profiles.
-- A clean run ends with "migration 67 verified".
--
-- WHAT IS CHECKED
--   1. One post per subject_key.
--   2. The follow-up claim is taken once.
--   3. The checks: an unknown kind or outcome, a mileage row with no event, a
--      card row with one, closed_at without closed_how, a row naming nobody.
--   4. A card number is 4 digits and held by one person. An employee cannot set
--      it, or has_car, on their own row.
--   5. A photo is recorded once. Deleting a reminder frees its charges.
--   6. Nobody signed in reads or writes the tables; the service role does.
-- ============================================================================

begin;

do $$
declare
  a uuid; b uuid; e uuid; r bigint; n integer; stmt text; t text; refused boolean;
begin
  select id into a from public.profiles order by created_at, id limit 1;
  select id into b from public.profiles where id <> a order by created_at, id limit 1;
  if b is null then raise exception 'need two people in profiles to run this file'; end if;

  -- ---- 1. one post per subject ----
  insert into public.receipt_reminders (kind, subject_key, event_date, deal_ids, label, profile_ids, slack_user_ids, channel_id)
    values ('mileage', 'verify:1', '2030-01-02', '{1}', 'Test', array[a], array['U0'], 'C0') returning id into r;

  -- ---- 2. the follow-up is claimed once ----
  update public.receipt_reminders set followup_outcome = 'sending' where id = r and followup_outcome is null;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'the first follow-up claim took % rows', n; end if;
  update public.receipt_reminders set followup_outcome = 'sending' where id = r and followup_outcome is null;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'the second follow-up claim took % rows', n; end if;

  -- ---- 4. (set up) one card, one person ----
  update public.profiles set company_card4 = '0001' where id = a;
  -- ---- 5. (set up) a photo and a charge ----
  insert into public.receipt_reminder_files (slack_file_id, reminder_id) values ('F0', r);
  insert into public.receipt_charges (charge_key, card4, charged_on, merchant, amount_cents, reminder_id)
    values ('verify-charge', '0001', '2030-01-02', 'Test', 100, r);

  -- ---- 1, 3, 4, 5. each of these must be refused ----
  foreach stmt in array array[
    format('insert into public.receipt_reminders (kind, subject_key, event_date, deal_ids, label, profile_ids, slack_user_ids, channel_id) values (''mileage'', ''verify:1'', ''2030-01-02'', ''{1}'', ''Test'', array[%L::uuid], array[''U0''], ''C0'')', a),
    format('insert into public.receipt_reminders (kind, subject_key, label, profile_ids, slack_user_ids, channel_id) values (''other'', ''verify:2'', ''Test'', array[%L::uuid], array[''U0''], ''C0'')', a),
    format('insert into public.receipt_reminders (kind, subject_key, label, profile_ids, slack_user_ids, channel_id) values (''mileage'', ''verify:2'', ''Test'', array[%L::uuid], array[''U0''], ''C0'')', a),
    format('insert into public.receipt_reminders (kind, subject_key, event_date, deal_ids, label, profile_ids, slack_user_ids, channel_id) values (''card'', ''verify:2'', ''2030-01-02'', ''{1}'', ''Test'', array[%L::uuid], array[''U0''], ''C0'')', a),
    'insert into public.receipt_reminders (kind, subject_key, label, profile_ids, slack_user_ids, channel_id) values (''card'', ''verify:2'', ''Test'', ''{}'', ''{}'', ''C0'')',
    format('update public.receipt_reminders set followup_outcome = ''maybe'' where id = %s', r),
    format('update public.receipt_reminders set closed_at = now() where id = %s', r),
    format('update public.profiles set company_card4 = ''12a4'' where id = %L', b),
    format('update public.profiles set company_card4 = ''0001'' where id = %L', b),
    format('insert into public.receipt_reminder_files (slack_file_id, reminder_id) values (''F0'', %s)', r)
  ] loop
    begin
      execute stmt;
    exception when unique_violation or check_violation then
      continue;
    end;
    raise exception 'accepted: %', stmt;
  end loop;

  -- ---- 4. only a manager sets who has a car or holds a card ----
  select id into e from public.profiles where role = 'employee' order by created_at, id limit 1;
  if e is null then raise exception 'need one employee in profiles to run this file'; end if;
  foreach stmt in array array['has_car = true', 'company_card4 = ''0002'''] loop
    perform set_config('request.jwt.claims', json_build_object('sub', e::text, 'role', 'authenticated')::text, true);
    begin
      set local role authenticated;
      execute format('update public.profiles set %s where id = %L', stmt, e);
      refused := false;
    exception when insufficient_privilege then refused := true;
    end;
    reset role;
    perform set_config('request.jwt.claims', '', true);
    if not refused then raise exception 'an employee may set %', stmt; end if;
  end loop;

  delete from public.receipt_reminders where id = r;
  select count(*) into n from public.receipt_charges where charge_key = 'verify-charge' and reminder_id is null;
  if n <> 1 then raise exception 'deleting a reminder should free its charge'; end if;

  -- ---- 6. the service role alone ----
  foreach t in array array['receipt_reminders', 'receipt_charges', 'receipt_reminder_files'] loop
    if has_table_privilege('anon', 'public.' || t, 'select') or has_table_privilege('authenticated', 'public.' || t, 'select')
       or has_table_privilege('authenticated', 'public.' || t, 'insert') or has_table_privilege('authenticated', 'public.' || t, 'update') then
      raise exception 'anon or authenticated holds privileges on %', t;
    end if;
    if not has_table_privilege('service_role', 'public.' || t, 'insert') then
      raise exception 'service_role cannot insert into %', t;
    end if;
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass) then
      raise exception 'row level security is off on %', t;
    end if;
  end loop;

  raise notice 'migration 67 verified';
end $$;

rollback;
