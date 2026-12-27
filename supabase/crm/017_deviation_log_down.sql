-- Undo crm/017: drop the deviation log, its view and its three functions, with
-- every deviation and every triage decision in it. Nothing else in the
-- database refers to them. Sources that write to the log fail until it is put
-- back, so stop them first.
BEGIN;
DROP VIEW IF EXISTS public.deviation_queues;
DROP FUNCTION IF EXISTS public.deviation_report(text,text,text,text,text,text,text,jsonb,text,text,timestamptz);
DROP FUNCTION IF EXISTS public.deviation_cleared(text,timestamptz);
DROP TABLE IF EXISTS public.deviations;
DROP FUNCTION IF EXISTS public.deviation_kind_lasts(text);
COMMIT;
