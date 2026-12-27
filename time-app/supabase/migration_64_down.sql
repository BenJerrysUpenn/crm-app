-- ============================================================================
-- Withers Time, rollback for migration 64 (a first date for weekly
-- availability). Run in the Supabase SQL editor, AFTER the app is rolled back:
-- the app that ships migration 64 writes repeat_from on every weekly save.
-- Safe to re-run.
--
-- DATA LOST: each weekly row's first date. Every weekly row then applies from
-- the day it was saved, so one added for a later start reaches back to its
-- save date.
-- ============================================================================

begin;

alter table public.availability drop constraint if exists availability_repeat_from_weekly;
alter table public.availability drop column if exists repeat_from;

commit;
