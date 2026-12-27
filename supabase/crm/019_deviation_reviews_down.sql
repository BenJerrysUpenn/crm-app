-- Undo crm/019: drop the verdicts table and its function, with every verdict
-- in it. Nothing else in the database refers to them. The deviations that
-- disagreeing verdicts became (fingerprint 'review:<id>') stay in the deviation
-- log, since each is a deviation in its own right; they only lose the verdict
-- row their fingerprint points at. The deviation review tab on the Queues page
-- shows an error until the table is put back.
BEGIN;
DROP FUNCTION IF EXISTS public.deviation_review_record(bigint,text,text,text,text,timestamptz);
DROP TABLE IF EXISTS public.deviation_reviews;
COMMIT;
