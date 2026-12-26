-- Undo crm/023: drop the first responder's investigations, with every row in
-- them. Nothing else in the database refers to the table, and the deviation
-- log keeps every row and column it had. The responder's jobs fail, saying the
-- table is missing, until the up is run again, so switch them off first.
BEGIN;
DROP TABLE IF EXISTS public.responder_investigations;
COMMIT;
