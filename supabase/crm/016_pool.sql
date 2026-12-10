-- ============================================================================
-- Withers CRM — migration crm/016: the machine pool's reports, job list and
-- run history
--
-- Run once in the Supabase SQL editor, or:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/crm/016_pool.sql
-- then check it with:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/crm/016_pool_verify.sql
-- Undo: supabase/crm/016_pool_down.sql (drops the three tables and every row
-- in them). Stop the pool's workers and dispatcher first, or they fail on every
-- poll (withers-ventures-home pool/README.md, "Undo").
-- Idempotent: safe to re-run. Needs nothing else in the database. Nothing in
-- crm-app reads these tables; apply it whenever.
--
-- WHY
-- ---
-- withers-ventures-home #737 Dispatcher v1, the first piece of #78 [MAP]
-- Production on a pool of four machines (the human's rulings of 2026-11-19).
-- bj-box, the Dell, the Surface Book 2 and the Pi 4 run production; the Macs
-- only develop. bj-box decides when a job is due and which machine runs it;
-- each machine's worker fetches its own jobs. bj-box never logs into the home
-- machines: the database is the only thing between them.
--
-- WHAT THIS ADDS
-- --------------
-- pool_machines   one row per machine, overwritten by its worker every 30
--                 seconds: free memory, CPU load, the jobs it is running,
--                 whether it is on the metered phone hotspot, and what it
--                 may take (heavy jobs, bj-box's free-memory floor).
-- pool_jobs       the job list. One row per run of a job: the dispatcher
--                 writes it ("run X on Y"), the machine's worker claims it,
--                 runs it and writes the result back. A finished row IS the
--                 run's history row: start, end, result, peak memory. Kept
--                 90 days.
--                   wanted  -> queued -> running -> done | failed | lost
--                 wanted   due, no machine chosen yet (the dispatcher's own
--                          due runs, and `pool run <job>` from a person)
--                 queued   placed on `machine`; its worker has not claimed it
--                 running  claimed; started_at is set
--                 done     exited 0
--                 failed   exited non-zero, timed out, could not start, or no
--                          machine could take it for an hour
--                 lost     its worker restarted or its machine stopped
--                          reporting while it ran; whether it finished is not
--                          known
-- pool_job_days   the roll-up: one row per job per machine per day (New York),
--                 written by the dispatcher when it deletes pool_jobs rows
--                 older than 90 days.
--
-- WHO MAY DO WHAT
-- ---------------
-- Row security on, no policy, every privilege revoked from anon and
-- authenticated: nothing reaches these tables through PostgREST. The
-- dispatcher and the workers connect as the database owner over the pooler,
-- as the db-copy hosts and the Dell coi-worker do.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.pool_machines (
  machine text PRIMARY KEY CHECK (machine ~ '^[a-z][a-z0-9-]*$'),
  reported_at timestamptz NOT NULL,
  started_at timestamptz,
  mem_total_mb integer NOT NULL CHECK (mem_total_mb >= 0),
  mem_free_mb integer NOT NULL CHECK (mem_free_mb >= 0),
  cpus smallint NOT NULL CHECK (cpus > 0),
  load1 numeric(6,2) NOT NULL CHECK (load1 >= 0),
  running text[] NOT NULL DEFAULT '{}',
  on_hotspot boolean NOT NULL DEFAULT false,
  takes_heavy boolean NOT NULL,
  mem_floor_mb integer NOT NULL DEFAULT 0 CHECK (mem_floor_mb >= 0),
  revision text
);

CREATE TABLE IF NOT EXISTS public.pool_jobs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job text NOT NULL,
  due_at timestamptz NOT NULL,
  requested_by text NOT NULL DEFAULT 'schedule',
  status text NOT NULL DEFAULT 'wanted'
    CHECK (status IN ('wanted','queued','running','done','failed','lost')),
  machine text,
  placed_at timestamptz,
  placed_why text,
  started_at timestamptz,
  finished_at timestamptz,
  exit_code integer,
  peak_mem_mb integer CHECK (peak_mem_mb >= 0),
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status = 'wanted' OR machine IS NOT NULL OR status = 'failed'),
  CHECK (status NOT IN ('done','failed','lost') OR finished_at IS NOT NULL)
);

-- One scheduled run per job per due time: a dispatcher that restarts, or two
-- that run at once by mistake, cannot write a run twice. Runs a person asks
-- for (`pool run`) are not limited.
CREATE UNIQUE INDEX IF NOT EXISTS pool_jobs_one_per_slot
  ON public.pool_jobs (job, due_at) WHERE requested_by = 'schedule';

-- A worker's poll: its own open rows (wanted, queued, running), oldest due first.
CREATE INDEX IF NOT EXISTS pool_jobs_open
  ON public.pool_jobs (machine, status, due_at) WHERE status IN ('wanted','queued','running');

-- The history: a job's runs, newest first; and the 90-day roll-up's scan.
CREATE INDEX IF NOT EXISTS pool_jobs_job_created ON public.pool_jobs (job, created_at DESC);
CREATE INDEX IF NOT EXISTS pool_jobs_finished ON public.pool_jobs (finished_at);

CREATE TABLE IF NOT EXISTS public.pool_job_days (
  day date NOT NULL,
  job text NOT NULL,
  machine text NOT NULL,
  runs integer NOT NULL CHECK (runs >= 0),
  done integer NOT NULL CHECK (done >= 0),
  failed integer NOT NULL CHECK (failed >= 0),
  lost integer NOT NULL CHECK (lost >= 0),
  total_seconds numeric(12,1) NOT NULL DEFAULT 0,
  max_seconds numeric(10,1),
  max_peak_mem_mb integer,
  PRIMARY KEY (day, job, machine)
);

ALTER TABLE public.pool_machines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pool_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pool_job_days ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.pool_machines FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.pool_jobs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.pool_job_days FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.pool_jobs_id_seq FROM PUBLIC, anon, authenticated;

COMMIT;
