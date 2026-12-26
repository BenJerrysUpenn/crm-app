-- ============================================================================
-- Withers CRM — migration crm/023: what the first responder found
--
-- Run once in the Supabase SQL editor, or:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/crm/023_responder_investigations.sql
-- then check it with:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/crm/023_responder_investigations_verify.sql
-- Undo: supabase/crm/023_responder_investigations_down.sql (drops the table,
-- with every investigation in it; the deviation log is not touched).
-- Idempotent: safe to re-run. Needs crm/017 (the deviation log) first.
--
-- WHY
-- ---
-- withers-ventures-home #953 First responder, a child of #134 [MAP] Bug
-- reporting & triage for the software factory. When a process fails, one agent
-- investigates it on the evidence and works out the fix. In its trial it
-- changes nothing: what it found is kept here, and the deviations' own triage
-- columns are never written.
--
-- WHAT THIS ADDS
-- --------------
-- responder_investigations  one row per incident: deviations with one cause.
--   incident                the cause's key, worked out in code. Unique, so two
--                           machines can never investigate one incident twice.
--   deviation_ids           the deviations that belong to it; a later one with
--                           the same cause joins the row.
--   mode                    trial (changes nothing) | live.
--   status, tries           queued (not tried yet) | running (claimed) | done |
--                           failed (tried again) | gave_up (out of tries: a
--                           person's).
--   machine, revision       the machine that investigated, or queued it, and
--                           the code that investigated (none while queued).
--                           started_at is when, for either.
--   finding                 the investigation's whole checked answer, empty until
--                           there is one.
--   verdict                 real | stale_alarm | transient | needs_person |
--                           unclear. Read from finding, as are severity and
--                           reproduced, so a row holds one copy of its answer.
--   patch                   the proposed change as a diff, if there is one.
--   error                   why the last try failed.
--   reported_at             when the daily summary told a person.
--
-- WHO MAY DO WHAT
-- ---------------
-- As crm/017: row security on, no policy, every privilege revoked from anon
-- and authenticated. The responder connects as the database owner.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.responder_investigations (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  incident text NOT NULL UNIQUE CHECK (btrim(incident) <> ''),
  queue text NOT NULL,
  kind text NOT NULL,
  summary text NOT NULL CHECK (btrim(summary) <> ''),
  deviation_ids bigint[] NOT NULL CHECK (cardinality(deviation_ids) > 0),
  mode text NOT NULL CHECK (mode IN ('trial','live')),
  status text NOT NULL CHECK (status IN ('queued','running','done','failed','gave_up')),
  tries integer NOT NULL DEFAULT 1 CHECK (tries >= 0),
  machine text NOT NULL,
  revision text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  verdict text GENERATED ALWAYS AS (finding->>'verdict') STORED
    CHECK (verdict IN ('real','stale_alarm','transient','needs_person','unclear')),
  severity text GENERATED ALWAYS AS (finding->>'severity') STORED
    CHECK (severity IN ('over_bar','under_bar')),
  reproduced text GENERATED ALWAYS AS (finding->>'reproduced') STORED
    CHECK (reproduced IN ('yes','no','not_possible')),
  finding jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(finding) = 'object'),
  patch text,
  cost_usd numeric(12,4) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  error text,
  reported_at timestamptz,
  -- Queued or running means not finished, and only then.
  CHECK ((status IN ('queued','running')) = (finished_at IS NULL)),
  -- Queued means not tried yet, and only then.
  CHECK ((status = 'queued') = (tries = 0)),
  -- Done means there is a verdict; a try that failed says why.
  CHECK (status <> 'done' OR verdict IS NOT NULL),
  CHECK (status NOT IN ('failed','gave_up') OR error IS NOT NULL)
);

-- The daily summary: finished and not yet told to a person.
CREATE INDEX IF NOT EXISTS responder_investigations_unreported
  ON public.responder_investigations (finished_at) WHERE reported_at IS NULL;

ALTER TABLE public.responder_investigations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.responder_investigations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.responder_investigations_id_seq FROM PUBLIC, anon, authenticated;
COMMIT;
