-- Undo crm/016: drop the machine pool's three tables, with every report, job
-- row, run history row and daily roll-up in them. Nothing else in the database
-- refers to them. Stop the pool's workers and dispatcher first
-- (withers-ventures-home pool/README.md, "Undo"), or they fail on every poll.
BEGIN;
DROP TABLE IF EXISTS public.pool_job_days;
DROP TABLE IF EXISTS public.pool_jobs;
DROP TABLE IF EXISTS public.pool_machines;
COMMIT;
