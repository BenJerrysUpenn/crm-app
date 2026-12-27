-- Migration 65 applied again (verify.sh runs this right after migration 65).
-- After its rollback the Concessions shift type is back on the Schedule page; a
-- plain re-run leaves a type retired in the app retired. Ends as it started:
-- 65 applied, Concessions active.

\ir ../migration_65_down.sql
do $$
begin
  if (select active from public.shift_types where name = 'Concessions') then
    raise exception 'the rollback of 65 should retire Concessions';
  end if;
end
$$;

\ir ../migration_65.sql
do $$
begin
  if (select active from public.shift_types where name = 'Concessions') is distinct from true then
    raise exception 'after its rollback, 65 applied again should make Concessions active again';
  end if;
end
$$;

update public.shift_types set active = false where name = 'Concessions';
\ir ../migration_65.sql
do $$
begin
  if (select active from public.shift_types where name = 'Concessions') is distinct from false then
    raise exception 'a re-run of 65 should leave a Concessions type retired in the app retired';
  end if;
end
$$;

update public.shift_types set active = true where name = 'Concessions';
