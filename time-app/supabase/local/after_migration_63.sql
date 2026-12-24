-- Migration 63 rolled back and applied again (verify.sh runs this right after
-- migration 63). The rollback keeps what a ride pays: its fare becomes parking
-- on a typed trip, Approved ones included. Ends as it started: 63 applied, no
-- reimbursements.

insert into public.travel_reimbursements (profile_id, reason_kind, reason_note, trip_date, mileage_mode, miles, ride_fare_cents, receipt_paths)
select id, 'errands', 'Depot', '2026-10-22', 'ride', 0, 1834, array['x/receipts/1.jpg'] from public.profiles order by id limit 1;
update public.travel_reimbursements set status = 'approved' where mileage_mode = 'ride';

\ir ../migration_63_down.sql
do $$
declare r record;
begin
  select * into r from public.travel_reimbursements_payable where trip_date = '2026-10-22';
  if r.parking_cents is distinct from 1834 or r.total_cents is distinct from 1834 then
    raise exception 'after the rollback of 63 the ride pays % (parking %), not 1834', r.total_cents, r.parking_cents;
  end if;
  if (select mileage_mode || '/' || reason_note from public.travel_reimbursements where id = r.id) <> 'typed/Depot. Uber or Lyft fare' then
    raise exception 'the rollback of 63 should leave a typed trip whose note says what it was';
  end if;
end
$$;
\ir ../migration_63_down.sql

\ir ../migration_63.sql
\ir ../migration_63.sql
alter table public.travel_reimbursements disable trigger guard_travel_reimbursement;
delete from public.travel_reimbursements where trip_date = '2026-10-22';
alter table public.travel_reimbursements enable trigger guard_travel_reimbursement;
