-- vet402 2026-11-30 — WO-1: per-caller call counts for the weekly top-1 share in publicApiUsage.weeklyCallers.
--
-- Additive only. Both columns have safe defaults, nothing is dropped or rewritten. Safe to re-run.
-- Until this is applied, the code falls back to the old writes and top1Share stays null.
-- Apply (owner or the vet402 session, not from a test shell):
--   psql "$U" -X -v ON_ERROR_STOP=1 -f scripts/sql/2026-11-30-keyless-caller-calls.sql
-- Undo:
--   ALTER TABLE keyless_caller_days DROP COLUMN IF EXISTS calls;
--   ALTER TABLE keyless_caller_weekly DROP COLUMN IF EXISTS total_calls, DROP COLUMN IF EXISTS top1_calls;

SET lock_timeout = '3s';
ALTER TABLE keyless_caller_days ADD COLUMN IF NOT EXISTS calls integer NOT NULL DEFAULT 1;
ALTER TABLE keyless_caller_weekly ADD COLUMN IF NOT EXISTS total_calls integer;
ALTER TABLE keyless_caller_weekly ADD COLUMN IF NOT EXISTS top1_calls integer;
