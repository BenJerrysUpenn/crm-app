-- ============================================================================
-- Withers Time, migration 64: a first date for weekly availability
-- Run once in the Supabase SQL editor, after migration_63.sql. Safe to re-run.
--
-- VERIFY. supabase/migration_64_verify.sql. ROLLBACK. supabase/migration_64_down.sql.
--
-- WHY (the owner, 2026-12-26). "Repeats every Mon" added on a Monday three
-- weeks out also covered the Mondays before it: a weekly row started on the
-- day it was saved. It now starts on the day it was added to.
--
-- WHAT THIS ADDS
--   availability.repeat_from: the first date a weekly row applies. Null, which
--   is what every existing row stays, means the day the row was saved
--   (created_at), as before. Only a weekly row (weekday set) may carry one,
--   and not one after its repeat_until.
--
-- WHO MAY TOUCH IT. availability's existing policies.
--
-- ORDER WITH THE CODE. Either order is safe. Applied first: the old code never
-- writes the column and ignores it. Code first: saving weekly availability is
-- refused with a message until this runs; everything else works.
-- ============================================================================

begin;

alter table public.availability add column if not exists repeat_from date;

alter table public.availability drop constraint if exists availability_repeat_from_weekly;
alter table public.availability add constraint availability_repeat_from_weekly
  check (repeat_from is null or (weekday is not null and (repeat_until is null or repeat_from <= repeat_until)));

commit;
