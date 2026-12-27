-- ============================================================================
-- Withers CRM — migration crm/020: what deviation triage would have decided
--
-- Run once in the Supabase SQL editor, or:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/crm/020_deviation_triage_predictions.sql
-- then check it with:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/crm/020_deviation_triage_predictions_verify.sql
-- Undo: supabase/crm/020_deviation_triage_predictions_down.sql (drops both
-- tables, with every run and prediction in them; the deviation log is not
-- touched).
-- Idempotent: safe to re-run. Needs crm/017 (the deviation log) first.
--
-- WHY
-- ---
-- withers-ventures-home #879 Deviation triage backtest, a child of #134 [MAP]
-- Bug reporting & triage for the software factory; its words are in that
-- repo's GLOSSARY.md. Before deviation triage goes live (#880), it is run over
-- the past pile without fixing anything (decision 16), and the human reviews,
-- card by card on the deviation review tab, what it would have decided beside
-- what actually happened. Those decisions are predictions, not triage: the
-- deviations' own severity/outcome/issue columns hold what really happened
-- (for imported rows, the truth from GitHub) and are never written by a
-- backtest. So the predictions live here, one run at a time.
--
-- WHAT THIS ADDS
-- --------------
-- deviation_triage_runs         one row per run of deviation triage over a set
--                               of deviations.
--   mode                        backtest (over the past pile) | live (#880 may
--                               log its runs here too).
--   transport                   api (the Anthropic API) | cli (Claude Code).
--   models, cost_usd, summary   the models per step, what the run cost at list
--                               prices, and its agreement numbers.
-- deviation_triage_predictions  one row per deviation per run: what deviation
--                               triage decided.
--   severity, bar,              over or under the severity bar, the bar's
--   severity_reason             category, and why. Empty only when step 0's
--                               fingerprint match attached it before severity.
--   outcome, attached_to        fixed | attached | noise | waiting | question;
--                               attached names the known issue '<repo>#<n>'.
--   reproduced, how             yes | no | unclear, and how.
--   lenses                      the lens groupings: [{lens, members, cause}].
--   decided_by                  fingerprint | severity | reproduce: the step
--                               that settled the outcome.
--   actual, agrees              (backtest) what actually happened, and whether
--                               the prediction agrees with its answer key.
-- The deviation review tab shows, per card, the newest backtest prediction.
--
-- WHO MAY DO WHAT
-- ---------------
-- As crm/017 and crm/019: row security on, no policy, every privilege revoked
-- from anon and authenticated. The backtest and the Queues page connect as the
-- database owner.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.deviation_triage_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  mode text NOT NULL CHECK (mode IN ('backtest','live')),
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  revision text,
  transport text NOT NULL CHECK (transport IN ('api','cli')),
  models jsonb NOT NULL DEFAULT '{}'::jsonb,
  cost_usd numeric(12,4) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  note text,
  CHECK (finished_at IS NULL OR finished_at >= started_at)
);

CREATE TABLE IF NOT EXISTS public.deviation_triage_predictions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id bigint NOT NULL REFERENCES public.deviation_triage_runs (id),
  deviation_id bigint NOT NULL REFERENCES public.deviations (id),
  severity text CHECK (severity IN ('over_bar','under_bar')),
  bar text CHECK (bar IN ('money','filing','payroll','tax','customer_sees',
                          'lost_data','fully_blocked','none')),
  severity_reason text,
  outcome text NOT NULL CHECK (outcome IN ('fixed','attached','noise','waiting','question')),
  attached_to text CHECK (attached_to ~ '^[A-Za-z0-9_.-]+#[0-9]+$'),
  reproduced text CHECK (reproduced IN ('yes','no','unclear')),
  how text,
  lenses jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(lenses) = 'array'),
  note text NOT NULL CHECK (btrim(note) <> ''),
  decided_by text NOT NULL CHECK (decided_by IN ('fingerprint','severity','reproduce')),
  cost_usd numeric(12,6) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  actual jsonb NOT NULL DEFAULT '{}'::jsonb,
  agrees jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, deviation_id),
  -- Attached means there is a known issue to point at, and only then.
  CHECK ((outcome = 'attached') = (attached_to IS NOT NULL)),
  -- Severity is judged unless the fingerprint attached it first.
  CHECK (severity IS NOT NULL OR decided_by = 'fingerprint'),
  -- Over the bar goes straight to a fix, unless it was attached.
  CHECK (severity IS DISTINCT FROM 'over_bar' OR outcome IN ('fixed','attached'))
);

-- A card's predictions, newest run first.
CREATE INDEX IF NOT EXISTS deviation_triage_predictions_deviation
  ON public.deviation_triage_predictions (deviation_id, run_id DESC);

ALTER TABLE public.deviation_triage_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deviation_triage_predictions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.deviation_triage_runs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.deviation_triage_predictions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.deviation_triage_runs_id_seq FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.deviation_triage_predictions_id_seq FROM PUBLIC, anon, authenticated;
COMMIT;
