-- Migration 62 applied again (verify.sh runs this right after migration 62).
-- After its rollback the Training shift type is back on the Schedule page; a
-- plain re-run leaves a type retired in the app retired. Ends as it started:
-- 62 applied, Training active.

\ir ../migration_62_down.sql
do $$
begin
  if (select active from public.shift_types where name = 'Training') then
    raise exception 'the rollback of 62 should retire Training';
  end if;
end
$$;

\ir ../migration_62.sql
do $$
begin
  if (select active from public.shift_types where name = 'Training') is distinct from true then
    raise exception 'after its rollback, 62 applied again should make Training active again';
  end if;
end
$$;

update public.shift_types set active = false where name = 'Training';
\ir ../migration_62.sql
do $$
begin
  if (select active from public.shift_types where name = 'Training') is distinct from false then
    raise exception 'a re-run of 62 should leave a Training type retired in the app retired';
  end if;
end
$$;

update public.shift_types set active = true where name = 'Training';
