-- ============================================================================
-- Withers Time, rollback for migration 65 (Concessions shift type, its crew kept
-- apart on labor_daily_actuals). Run by hand. Safe to re-run.
--
-- DATA LOST: each day's concession_hours and concession_wages. bj-finance can set
-- them again (`python -m modules.labor_actuals rebuild`) once 65 is back.
-- Deploy the time app without the concessions split first: the Labor vs target
-- card reads both columns, and bj-finance's day writer refuses to write
-- until they exist. The Concessions shift type is retired, not deleted, so
-- shifts already on the schedule keep their label and colour; applying 65
-- again makes it active again.
-- ============================================================================

begin;

alter table public.labor_daily_actuals drop constraint if exists labor_daily_actuals_concession_check;
alter table public.labor_daily_actuals drop column if exists concession_wages;
alter table public.labor_daily_actuals drop column if exists concession_hours;

update public.shift_types set active = false where lower(btrim(name)) = 'concessions';

commit;
