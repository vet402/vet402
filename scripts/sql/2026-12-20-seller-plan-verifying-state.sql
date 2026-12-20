-- Seller-plan: a row opened before facilitator verify is verifying, not received.
-- Additive. Existing received rows stay received and keep the old settle path.
-- Code may deploy first: insertReceived writes received until this file is applied.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-20-seller-plan-verifying-state.sql

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$
DECLARE
  dup_hosts text;
BEGIN
  IF to_regclass('public.seller_plan_authorizations') IS NOT NULL THEN
    SELECT string_agg(host || ' (' || n || ')', ', ') INTO dup_hosts
    FROM (
      SELECT host, count(*) AS n FROM seller_plan_authorizations
      WHERE state IN ('verifying', 'received', 'settling', 'pending')
      GROUP BY host HAVING count(*) > 1
    ) d;
    IF dup_hosts IS NOT NULL THEN
      RAISE EXCEPTION 'seller_plan: these hosts have more than one open payment row: %', dup_hosts
        USING HINT = 'Nothing was changed. Run the cron /api/cron/seller-plan-open-rows until each host has at most one open row, then run this file again.';
    END IF;
  END IF;
END
$$;

ALTER TABLE seller_plan_authorizations DROP CONSTRAINT IF EXISTS seller_plan_authorizations_state_check;
ALTER TABLE seller_plan_authorizations
  ADD CONSTRAINT seller_plan_authorizations_state_check
  CHECK (state IN ('verifying', 'received', 'settling', 'pending', 'released', 'settled', 'failed'));

DROP INDEX IF EXISTS seller_plan_authorizations_one_open_per_host;
CREATE UNIQUE INDEX seller_plan_authorizations_one_open_per_host
  ON seller_plan_authorizations (host) WHERE state IN ('verifying', 'received', 'settling', 'pending');

COMMIT;
