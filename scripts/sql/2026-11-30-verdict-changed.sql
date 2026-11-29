-- WO-5: verdict_changed on x402_delisting_events (apply on owner DB).
-- No CHECK constraint on event_type in scripts/sql; this is idempotent documentation.
-- If production has a CHECK, extend it to include verdict_changed before deploy with PAID_CHANGE_NOTIFY=1.

COMMENT ON COLUMN x402_delisting_events.event_type IS
  'delisted | relisted | settle_drop | verdict_changed (verdict_changed when PAID_CHANGE_NOTIFY=1)';