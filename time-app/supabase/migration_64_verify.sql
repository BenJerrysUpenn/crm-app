-- ============================================================================
-- Withers Time, verification for migration 64 (a first date for weekly
-- availability)
--
-- Run by hand against a database with migration 64 applied, or locally with
-- every other verify file: `npm run test:db`. Everything happens inside one
-- transaction that ends in ROLLBACK. It needs one employee in public.profiles.
-- A clean run ends with "migration 64 verified".
--
-- WHAT IS CHECKED
--   1. A weekly row may carry a first date, up to and including its last, and
--      with no last date; and may carry none. A dated row carries none.
--   2. Refused: a first date after the last, and one on a dated row.
-- ============================================================================

begin;

do $$
declare
  emp uuid;
  bad text;
begin
  select id into emp from public.profiles where role = 'employee' order by created_at limit 1;
  if emp is null then raise exception 'need one employee in public.profiles to run this file'; end if;

  insert into public.availability (employee_id, weekday, specific_date, repeat_from, repeat_until) values
    (emp, 1, null, '2099-01-05', '2099-04-06'),
    (emp, 1, null, '2099-01-05', '2099-01-05'),
    (emp, 1, null, '2099-01-05', null),
    (emp, 1, null, null, '2099-04-06'),
    (emp, null, '2099-01-05', null, null);

  foreach bad in array array[
    '1, null, ''2099-01-12'', ''2099-01-05''',
    'null, ''2099-01-05'', ''2099-01-05'', null'
  ] loop
    begin
      execute format('insert into public.availability (employee_id, weekday, specific_date, repeat_from, repeat_until) values (%L, %s)', emp, bad);
      raise exception '2: should be refused: %', bad;
    exception when check_violation then null;
    end;
  end loop;

  raise notice 'migration 64 verified';
end $$;

rollback;
