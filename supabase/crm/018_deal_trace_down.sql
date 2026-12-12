-- Undo crm/018: stop tracing deals. Drops the deals_audit trigger, the
-- audit_deal_change() function and row_audit's app_name and actor_tag columns.
--
-- KEPT: every row_audit row, the deal rows included (table_name = 'deals'), as
-- migration 36's undo keeps the payroll_rulings rows. They stay readable
-- through the manager SELECT policy and harm nothing.
-- DATA LOST: app_name and actor_tag on those rows (no other table's rows have
-- them). Export first if they may be wanted:
--   copy (select id, app_name, actor_tag from public.row_audit
--          where app_name is not null or actor_tag is not null order by id)
--     to stdout with csv header;
-- deals itself is not touched. Safe to re-run.
BEGIN;
DROP TRIGGER IF EXISTS deals_audit ON public.deals;
DROP FUNCTION IF EXISTS public.audit_deal_change();
ALTER TABLE public.row_audit DROP COLUMN IF EXISTS actor_tag;
ALTER TABLE public.row_audit DROP COLUMN IF EXISTS app_name;
COMMIT;
