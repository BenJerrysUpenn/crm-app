-- Undo crm/015: drop coi_requests, its index and its policies, with every
-- request in it. deals (coi_required, coi_sent_at) is not touched. Stop the
-- Dell coi-worker first, or it fails on every poll. The popup then says
-- requesting is not switched on yet; Mark COI sent keeps working.
BEGIN;
DROP TABLE IF EXISTS public.coi_requests;
COMMIT;
