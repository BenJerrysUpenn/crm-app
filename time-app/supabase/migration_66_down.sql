-- ============================================================================
-- Withers Time, rollback for migration 66 (utility_payments). Run by hand.
-- Safe to re-run.
--
-- DATA LOST: which water and electric bills were approved, by whom, and what
-- happened to each. QuickBooks still holds the payments. Stop the bill job
-- first (withers-ventures-home agent-chrome), and check that no row reads
-- 'entering', 'pressing' or 'unknown': those need a look in QuickBooks.
-- ============================================================================

begin;
drop function if exists public.approve_utility_payment(uuid);
drop table if exists public.utility_payments;
drop function if exists public.guard_utility_payment();
commit;
