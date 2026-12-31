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
-- Migration 45's function, verbatim, before the columns go: the migration 67
-- body reads them on every profile update.
create or replace function public.guard_payroll_profile_columns()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if (new.qbo_employee_id is distinct from old.qbo_employee_id
      or new.pay_type is distinct from old.pay_type
      or new.role is distinct from old.role
      or new.hourly_rate is distinct from old.hourly_rate
      or new.active is distinct from old.active
      or new.is_overhead is distinct from old.is_overhead)
     and auth.uid() is not null
     and not (select public.is_manager()) then
    raise exception 'Only a manager may change role, qbo_employee_id, pay_type, hourly_rate, active or is_overhead'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;

comment on function public.guard_payroll_profile_columns() is
  'BEFORE UPDATE on profiles: only a manager (or a server context with no auth.uid()) may change role, qbo_employee_id, pay_type, hourly_rate, active or is_overhead. Migrations 26, 28 and 45.';

-- Trigger-only, as in migrations 26 and 28.
revoke execute on function public.guard_payroll_profile_columns() from public, anon, authenticated, service_role;

drop index if exists public.profiles_company_card4_key;
alter table public.profiles drop constraint if exists profiles_company_card4_check;
alter table public.profiles drop column if exists company_card4;
alter table public.profiles drop column if exists has_car;

commit;
