-- Undo crm/020: drop the triage runs and predictions, with every row in them.
-- Nothing else in the database refers to them, and the deviation log keeps
-- every row and column it had. The deviation review tab stops showing what
-- deviation triage would have decided (it checks the table is there first),
-- and a backtest can be stored again after the up is re-run.
BEGIN;
DROP TABLE IF EXISTS public.deviation_triage_predictions;
DROP TABLE IF EXISTS public.deviation_triage_runs;
COMMIT;
