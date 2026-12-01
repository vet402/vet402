-- A-L10: extend x402_delisting_events.event_type allowance (idempotent draft for owner DB).
-- Apply manually on production before PAID_CHANGE_NOTIFY=1 with new endpoint event types.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_class t ON c.conrelid = t.oid
    WHERE t.relname = 'x402_delisting_events'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%event_type%'
  ) THEN
  ALTER TABLE x402_delisting_events
    DROP CONSTRAINT IF EXISTS x402_delisting_events_event_type_check;
  ALTER TABLE x402_delisting_events
    ADD CONSTRAINT x402_delisting_events_event_type_check
    CHECK (
      event_type IN (
        'delisted',
        'relisted',
        'settle_drop',
        'verdict_changed',
        'payto_changed',
        'endpoint_down',
        'endpoint_recovered',
        'price_changed',
        'delivery_failed',
        'delivery_refunded'
      )
    );
  END IF;
END $$;

COMMENT ON COLUMN x402_delisting_events.event_type IS
  'delisted | relisted | settle_drop | verdict_changed | payto_changed | endpoint_down | endpoint_recovered | price_changed | delivery_failed | delivery_refunded (latter group when PAID_CHANGE_NOTIFY=1)';