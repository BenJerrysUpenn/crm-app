-- ============================================================================
-- Withers Time, migration 64: Concessions is its own shift type, its crew kept
-- apart in each day of hourly labor
-- Run once, after migration_63.sql. Safe to re-run. Additive only: the app
-- before it reads neither column, so apply it BEFORE the app that reads them
-- deploys (the Labor vs target card asks for both and says it could not load
-- without them).
--
-- VERIFY. supabase/migration_64_verify.sql. ROLLBACK. supabase/migration_64_down.sql.
--
-- WHY (the owner, 2026-12-26). "Make concessions staffing its own shift type",
-- so an event's labor is read against its own sales and not mixed with the
-- store's or with catering's. Salaried staff working an event stay store and
-- catering labor: no salaried hours are in these columns.
--
-- SCHEMA AND ONE SHIFT TYPE. This repo is public: no pay rows, names, sales or
-- rates are written here, and none may be.
--
-- WHAT THIS ADDS
--   shift_types      Concessions, not in-store: it never covers the floor in
--                    the coverage check. Left as it is if a Concessions type
--                    exists, except that one the rollback retired is made
--                    active again. A later re-run leaves a type retired in the
--                    app retired.
--   labor_daily_actuals (migration 46)
--     concession_hours of the day's hours, those on Concessions shifts. Never
--                    the same hours as catering, marketing or training: the
--                    four together are never more than the day's hours.
--     concession_wages what those hours cost, each person at their own paid
--                    rate for the period.
--     Both null on a day not split yet: unknown, never zero. bj-finance
--     writes them with the day (modules/labor_actuals.py publish, sweep) and
--     sets them on the days already published (`rebuild`). Same writers and
--     readers as the table.
-- ============================================================================

begin;

insert into public.shift_types (name, color, sort_order, in_store)
select 'Concessions', '#be123c', 11, false
where not exists (
  select 1 from public.shift_types where lower(btrim(name)) = 'concessions'
);

-- The rollback retires the type and drops the columns together, so a retired
-- type with no columns is the rollback's.
update public.shift_types set active = true
where lower(btrim(name)) = 'concessions' and not active
  and not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'labor_daily_actuals' and column_name = 'concession_hours'
  );

alter table public.labor_daily_actuals add column if not exists concession_hours numeric(8,2);
alter table public.labor_daily_actuals add column if not exists concession_wages numeric(12,2);

alter table public.labor_daily_actuals drop constraint if exists labor_daily_actuals_concession_check;
alter table public.labor_daily_actuals add constraint labor_daily_actuals_concession_check
  check (
    (concession_hours is null) = (concession_wages is null)
    and (
      concession_hours is null
      or (
        concession_hours >= 0 and concession_wages >= 0
        and concession_hours + coalesce(catering_hours, 0) + coalesce(marketing_hours, 0) + coalesce(training_hours, 0) <= hours
      )
    )
  );

commit;
