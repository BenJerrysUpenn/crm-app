-- ============================================================================
-- Withers Time, verification for migration 62 (Training shift type, training
-- kept apart on labor_daily_actuals)
--
-- Run by hand against a database with migration 62 applied, or locally with
-- every other verify file: `npm run test:db`. Everything happens inside one
-- transaction that ends in ROLLBACK. A clean run ends with "migration 62
-- verified". Every figure below is invented.
--
-- WHAT IS CHECKED
--   1. There is exactly one Training shift type, active and not in-store.
--   2. A day written without the split keeps both columns null; the split can
--      then be set, up to exactly the day's hours with catering and marketing.
--   3. Refused: hours without wages, wages without hours, a negative value,
--      and more catering, marketing and training hours than the day has,
--      also while catering and marketing are not split yet.
-- ============================================================================

begin;

do $$
declare
  bad text;
  h numeric;
  w numeric;
begin
  if (select count(*) from public.shift_types where lower(btrim(name)) = 'training') <> 1 then
    raise exception '1: there should be exactly one Training shift type';
  end if;
  if (select in_store from public.shift_types where lower(btrim(name)) = 'training') then
    raise exception '1: Training should not be in-store';
  end if;
  if not (select active from public.shift_types where lower(btrim(name)) = 'training') then
    raise exception '1: Training should be active, so it can be picked on the Schedule page';
  end if;

  insert into public.labor_daily_actuals (day, hours, wages, catering_premium, solo_close, period_start, period_end, source, built_by)
  values ('2099-01-05', 8, 120, 0, 0, '2099-01-05', '2099-01-18', 'punches', 'verify 62'),
         ('2099-01-06', 8, 120, 0, 0, '2099-01-05', '2099-01-18', 'punches', 'verify 62');
  select training_hours, training_wages into h, w from public.labor_daily_actuals where day = '2099-01-05';
  if h is not null or w is not null then
    raise exception '2: a day written without the split should keep both columns null';
  end if;
  update public.labor_daily_actuals
     set catering_hours = 3, catering_wages = 45, marketing_hours = 1, marketing_wages = 15, training_hours = 4, training_wages = 60
   where day = '2099-01-05';

  foreach bad in array array[
    'training_hours = 2, training_wages = null',
    'training_hours = null, training_wages = 30',
    'training_hours = -1, training_wages = 1',
    'training_hours = 1, training_wages = -1',
    'training_hours = 4.01, training_wages = 60'
  ] loop
    begin
      execute format('update public.labor_daily_actuals set %s where day = %L', bad, '2099-01-05');
      raise exception '3: should be refused: %', bad;
    exception when check_violation then null;
    end;
  end loop;

  begin
    update public.labor_daily_actuals set training_hours = 8.01, training_wages = 120 where day = '2099-01-06';
    raise exception '3: training hours above the day''s hours should be refused while nothing else is split';
  exception when check_violation then null;
  end;

  raise notice 'migration 62 verified';
end
$$;

rollback;
