-- vet402 2026-12-09 — one open paid priority re-measure per listing (url, method).
--
-- Safe to re-run. Runs in one transaction. NOT applied to production until the owner approves.
-- Procedure (current_database check first, then the duplicate check, then this file): docs/operations/priority-retest-open-uq.md
--
-- Why: the intake (src/lib/observatory/priority-retest-intake.ts) now inserts the request row as a reservation
-- BEFORE it settles the payment, with ON CONFLICT (url, method) WHERE status IN ('pending', 'l0_done') DO NOTHING.
-- This index makes the second of two simultaneous requests for one listing lose the insert, so it is refused
-- with 409 already_queued and never settled.
-- Until this index exists, that ON CONFLICT clause has no matching index and the insert fails, so the intake answers
-- 503 not_accepting_yet and settles nothing (fail closed). The route is also paused in code (PRIORITY_RETEST_PAUSED).
--
-- The CREATE fails, and the transaction rolls back, if two open rows already share (url, method).
-- Run the duplicate check in the procedure first.

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE UNIQUE INDEX IF NOT EXISTS priority_retest_requests_open_uq
  ON priority_retest_requests (url, method)
  WHERE status IN ('pending', 'l0_done');

COMMIT;
