-- Migration 66 applied again (verify.sh runs this right after migration 66).
-- A plain re-run keeps the payments already there; its rollback, run twice,
-- leaves nothing behind. Ends as it started: 66 applied, no payments.

insert into public.utility_payments (bill_key, payee, electric_cents, water_cents, total_cents, arrive_by, approve_by)
values ('after-66', 'Example Landlord', 10000, 2500, 12500, '2027-01-01', '2026-12-23');

\ir ../migration_66.sql
do $$
begin
  if (select count(*) from public.utility_payments where bill_key = 'after-66') <> 1 then
    raise exception 'a re-run of 66 should keep the payments already there';
  end if;
end
$$;

\ir ../migration_66_down.sql
\ir ../migration_66_down.sql
do $$
begin
  if to_regclass('public.utility_payments') is not null
     or to_regprocedure('public.approve_utility_payment(uuid)') is not null
     or to_regprocedure('public.guard_utility_payment()') is not null then
    raise exception 'the rollback of 66 should leave none of it behind';
  end if;
end
$$;

\ir ../migration_66.sql
