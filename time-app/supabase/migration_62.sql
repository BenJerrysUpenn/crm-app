-- ============================================================================
-- Withers Time, migration 62: Training is its own shift type, kept apart in
-- each day of hourly labor
-- Run once, after migration_61.sql. Safe to re-run. Additive only: the app
-- before it reads neither column, so apply it BEFORE the app that reads them
-- deploys (the Labor vs target card asks for both and says it could not load
-- without them).
--
-- VERIFY. supabase/migration_62_verify.sql. ROLLBACK. supabase/migration_62_down.sql.
--
-- WHY (the owner, 2026-12-10). "Training needs to be its own shift type and
-- have a budget and not count against labor ratios." The trainee and the
-- trainer both count toward the training budget; a salaried manager does not;
-- and a trainer is not running the store, so somebody else has to be.
--
-- SCHEMA AND ONE SHIFT TYPE. This repo is public: no budget, pay rows, names
-- or rates are written here, and none may be. The owners type the budget on
-- the Targets tab (control_settings key budget.training: no schema change).
--
-- WHAT THIS ADDS
--   shift_types      Training, not in-store: it never covers the floor in the
--                    coverage check. Left as it is if a Training type exists,
--                    except that one the rollback retired is made active
--                    again. A later re-run leaves a type retired in the app
--                    retired.
--   labor_daily_actuals (migration 46)
--     training_hours of the day's hours, those on Training shifts. Never the
--                    same hours as catering_hours or marketing_hours: the
--                    three together are never more than the day's hours.
--     training_wages what those hours cost, each person at their own paid
--                    rate for the period.
--     Both null on a day not split yet: unknown, never zero. bj-finance
--     writes them with the day (modules/labor_actuals.py publish, sweep) and
--     sets them on the days already published (`rebuild`). Same writers and
--     readers as the table.
-- ============================================================================

begin;

insert into public.shift_types (name, color, sort_order, in_store)
select 'Training', '#92400e', 10, false
where not exists (
  select 1 from public.shift_types where lower(btrim(name)) = 'training'
);

-- The rollback retires the type and drops the columns together, so a retired
-- type with no columns is the rollback's.
update public.shift_types set active = true
where lower(btrim(name)) = 'training' and not active
  and not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'labor_daily_actuals' and column_name = 'training_hours'
  );

alter table public.labor_daily_actuals add column if not exists training_hours numeric(8,2);
alter table public.labor_daily_actuals add column if not exists training_wages numeric(12,2);

alter table public.labor_daily_actuals drop constraint if exists labor_daily_actuals_training_check;
alter table public.labor_daily_actuals add constraint labor_daily_actuals_training_check
  check (
    (training_hours is null) = (training_wages is null)
    and (
      training_hours is null
      or (
        training_hours >= 0 and training_wages >= 0
        and training_hours + coalesce(catering_hours, 0) + coalesce(marketing_hours, 0) <= hours
      )
    )
  );

commit;
