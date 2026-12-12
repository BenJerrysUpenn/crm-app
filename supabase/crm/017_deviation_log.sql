-- ============================================================================
-- Withers CRM — migration crm/017: the deviation log
--
-- Run once in the Supabase SQL editor, or:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/crm/017_deviation_log.sql
-- then check it with:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/crm/017_deviation_log_verify.sql
-- Undo: supabase/crm/017_deviation_log_down.sql (drops the table, its view and
-- its three functions, with every row in it).
-- Idempotent: safe to re-run. Needs nothing else in the database. Nothing in
-- crm-app reads this table yet; apply it whenever.
--
-- WHY
-- ---
-- withers-ventures-home #870, the first child of #134 [MAP] Bug reporting &
-- triage for the software factory. Its words are defined in that repo's
-- GLOSSARY.md. A deviation is anything that departs from a documented process:
-- an item stuck or erroring or taking an unexpected branch, a process that
-- stops running, a queue below its target, a hand edit, an agent tripping up,
-- or a person's report. Every source writes here, to one table; the working
-- tables (deals, quote_jobs, receipts, ...) stay as they are and this table
-- points at their rows by queue label and item id. The Queues page reads the
-- `deviation_queues` view. Deviation triage writes what it decided on the same
-- row. Nothing is deleted: noise stays so a lens can find a pattern in it.
--
-- WHAT THIS ADDS
-- --------------
-- deviations        one row per deviation.
--   fingerprint     worked out in code by the source: the same problem seen
--                   again gets the same fingerprint.
--   queue, item_id  which process it belongs to and which item, if any.
--   kind            stuck | error | branch | stopped | below_target |
--                   hand_edit | trip_up | report.
--   lasting         deviation_kind_lasts(kind), true for stuck, stopped and
--                   below_target: a condition that holds until it clears. One open row per fingerprint; each
--                   sighting bumps last_seen_at and seen_count instead of
--                   adding a row, and cleared_at is set when it goes away.
--                   Every other kind is a moment: written once per
--                   fingerprint, cleared the moment it happens.
--   source,         what wrote it: a check, a process, a person, an agent, or
--   source_kind     an import of past history. An import's fingerprints start
--                   with 'import:', so a replayed episode never shares a row
--                   with a condition a live source holds open.
--   revision,       the code revision and machine it came from, for the lenses.
--   machine
--   severity,       what deviation triage decided: over or under the severity
--   outcome,        bar; fixed | attached (to a known issue) | noise | waiting
--   issue,          (for its group) | question (to a person); the home-repo
--   triaged_at,     issue it is attached to or fixed by.
--   triage_note
-- deviation_kind_lasts()  the one list of lasting kinds; the column and
--                         deviation_report() both read it.
-- deviation_report()      how every source writes: a lasting condition seen
--                         again updates its open row, a moment seen again is
--                         ignored. A source names the kind and needs no list.
-- deviation_cleared()     a source reports a lasting condition has gone, and
--                         when (an import passes the past time).
-- deviation_queues     per queue: open, untriaged and over-the-bar counts, the
--                      oldest open one, the count first seen in the last 28
--                      days and the last sighting. The Queues page reads this.
--
-- WHO MAY DO WHAT
-- ---------------
-- Row security on, no policy, every privilege revoked from anon and
-- authenticated, the functions not executable by them: nothing reaches the log
-- through PostgREST. Sources and the Queues page connect as the database owner
-- over the pooler, as the pool workers and the queues dashboard already do.
-- ============================================================================

BEGIN;

-- The one list of lasting kinds. Immutable, so the generated column can use it.
CREATE OR REPLACE FUNCTION public.deviation_kind_lasts(p_kind text)
RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT p_kind IN ('stuck','stopped','below_target')
$$;

CREATE TABLE IF NOT EXISTS public.deviations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  fingerprint text NOT NULL CHECK (btrim(fingerprint) <> ''),
  queue text NOT NULL CHECK (queue ~ '^[a-z][a-z0-9_]*$'),
  item_id text,
  kind text NOT NULL CHECK (kind IN ('stuck','error','branch','stopped',
                                     'below_target','hand_edit','trip_up','report')),
  lasting boolean GENERATED ALWAYS AS (public.deviation_kind_lasts(kind)) STORED,
  source text NOT NULL CHECK (btrim(source) <> ''),
  source_kind text NOT NULL CHECK (source_kind IN ('check','process','person','agent','import')),
  -- Imported history keeps to its own fingerprints (see the header).
  CHECK ((source_kind = 'import') = (fingerprint LIKE 'import:%')),
  summary text NOT NULL CHECK (btrim(summary) <> ''),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  revision text,
  machine text,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  seen_count integer NOT NULL DEFAULT 1 CHECK (seen_count > 0),
  cleared_at timestamptz,
  severity text CHECK (severity IN ('over_bar','under_bar')),
  outcome text CHECK (outcome IN ('fixed','attached','noise','waiting','question')),
  issue integer CHECK (issue > 0),
  triaged_at timestamptz,
  triage_note text,
  CHECK (last_seen_at >= first_seen_at),
  CHECK (cleared_at IS NULL OR cleared_at >= first_seen_at),
  -- A moment is over when it happens.
  CHECK (lasting OR cleared_at IS NOT NULL),
  -- Triage is recorded whole: an outcome and its time together.
  CHECK ((outcome IS NULL) = (triaged_at IS NULL)),
  -- Fixed or attached means there is an issue to point at.
  CHECK (outcome IS NULL OR outcome NOT IN ('fixed','attached') OR issue IS NOT NULL)
);

-- One open row per lasting condition: a source that sees it again updates it.
CREATE UNIQUE INDEX IF NOT EXISTS deviations_one_open
  ON public.deviations (fingerprint) WHERE lasting AND cleared_at IS NULL;
-- A moment is written once, however often its source runs over it.
CREATE UNIQUE INDEX IF NOT EXISTS deviations_one_moment
  ON public.deviations (fingerprint) WHERE NOT lasting;
-- The Queues page and the lenses: a queue's deviations, newest first.
CREATE INDEX IF NOT EXISTS deviations_queue_seen
  ON public.deviations (queue, first_seen_at DESC);
-- Deviation triage's inbox: everything not yet triaged, oldest first.
CREATE INDEX IF NOT EXISTS deviations_untriaged
  ON public.deviations (first_seen_at) WHERE outcome IS NULL;

CREATE OR REPLACE FUNCTION public.deviation_report(
  p_fingerprint text, p_queue text, p_item_id text, p_kind text,
  p_source text, p_source_kind text, p_summary text,
  p_detail jsonb DEFAULT '{}'::jsonb, p_revision text DEFAULT NULL,
  p_machine text DEFAULT NULL, p_at timestamptz DEFAULT now()
) RETURNS bigint
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_id bigint;
BEGIN
  IF public.deviation_kind_lasts(p_kind) THEN
    -- A lasting condition: its open row, or a new one if none is open.
    INSERT INTO public.deviations AS d
           (fingerprint, queue, item_id, kind, source, source_kind, summary,
            detail, revision, machine, first_seen_at, last_seen_at)
    VALUES (p_fingerprint, p_queue, p_item_id, p_kind, p_source, p_source_kind,
            p_summary, coalesce(p_detail, '{}'::jsonb), p_revision, p_machine,
            p_at, p_at)
    ON CONFLICT (fingerprint) WHERE lasting AND cleared_at IS NULL
    -- Sightings can arrive out of order (an import, a skewed clock): the open
    -- row spans the earliest and the latest of them.
    DO UPDATE SET first_seen_at = least(excluded.first_seen_at, d.first_seen_at),
                  last_seen_at = greatest(excluded.last_seen_at, d.last_seen_at),
                  seen_count = d.seen_count + 1,
                  summary = excluded.summary,
                  detail = excluded.detail,
                  revision = coalesce(excluded.revision, d.revision),
                  machine = coalesce(excluded.machine, d.machine)
    RETURNING d.id INTO v_id;
  ELSE
    -- A moment: written once, over when it happens.
    INSERT INTO public.deviations
           (fingerprint, queue, item_id, kind, source, source_kind, summary,
            detail, revision, machine, first_seen_at, last_seen_at, cleared_at)
    VALUES (p_fingerprint, p_queue, p_item_id, p_kind, p_source, p_source_kind,
            p_summary, coalesce(p_detail, '{}'::jsonb), p_revision, p_machine,
            p_at, p_at, p_at)
    ON CONFLICT (fingerprint) WHERE NOT lasting DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      SELECT id INTO v_id FROM public.deviations
       WHERE fingerprint = p_fingerprint AND NOT lasting;
    END IF;
  END IF;
  RETURN v_id;
END $$;

-- p_at is when the condition went away: now() for a live source, the past
-- time for an import replaying history. Never before its last sighting, and
-- a clear dated before the open row started closes nothing.
CREATE OR REPLACE FUNCTION public.deviation_cleared(p_fingerprint text,
                                                    p_at timestamptz DEFAULT now())
RETURNS bigint
LANGUAGE sql SET search_path = public, pg_temp AS $$
  UPDATE public.deviations
     SET cleared_at = greatest(p_at, last_seen_at)
   WHERE fingerprint = p_fingerprint AND lasting AND cleared_at IS NULL
     AND first_seen_at <= p_at
  RETURNING id
$$;

CREATE OR REPLACE VIEW public.deviation_queues
WITH (security_invoker = true) AS
SELECT queue,
       count(*) FILTER (WHERE lasting AND cleared_at IS NULL)        AS open,
       min(first_seen_at) FILTER (WHERE lasting AND cleared_at IS NULL) AS oldest_open_at,
       count(*) FILTER (WHERE outcome IS NULL)                        AS untriaged,
       -- Over the bar and not settled: a condition still holding, or a
       -- moment that triage has not yet fixed, attached or called noise.
       count(*) FILTER (WHERE severity = 'over_bar'
                          AND ((lasting AND cleared_at IS NULL)
                               OR outcome IS NULL
                               OR outcome IN ('waiting','question'))) AS over_bar_open,
       count(*) FILTER (WHERE first_seen_at > now() - interval '28 days') AS last_28_days,
       max(last_seen_at)                                              AS last_seen_at
  FROM public.deviations
 GROUP BY queue;

ALTER TABLE public.deviations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.deviations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.deviation_queues FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.deviations_id_seq FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.deviation_kind_lasts(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.deviation_report(text,text,text,text,text,text,text,jsonb,text,text,timestamptz)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.deviation_cleared(text,timestamptz) FROM PUBLIC, anon, authenticated;
COMMIT;
