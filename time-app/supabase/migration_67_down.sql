-- ============================================================================
-- Withers Time, rollback for migration 67 (receipt reminders in Slack)
-- Stop bj-receipt-reminders.timer on bj-box first. This drops who has a car and
-- who holds which card; to keep them, first run:
--   copy (select id, has_car, company_card4 from public.profiles
--         where has_car is not null or company_card4 is not null) to stdout with csv header;
-- The Team page treats a missing has_car column as "not set".
-- ============================================================================

begin;

drop table if exists public.receipt_reminder_files;
drop table if exists public.receipt_charges;
drop table if exists public.receipt_reminders;
drop index if exists public.profiles_company_card4_key;
alter table public.profiles drop constraint if exists profiles_company_card4_check;
alter table public.profiles drop column if exists company_card4;
alter table public.profiles drop column if exists has_car;

commit;
