-- 2026-12-11 D1 B1: 台帳 x402_overage_payments の一意キーを tx から payment_key（network:payer:nonce）へ。
--
-- 【順序】コードが先、この SQL が後。
--   この SQL は tx の一意制約を外す。外した後に古いコードの `ON CONFLICT (tx)` が走ると、推論できる一意が無く
--   「there is no unique or exclusion constraint matching the ON CONFLICT specification」（42P10）で挿入が落ちる
--   （tests/ledger-payment-key.pg.test.ts で固定）。先に、台帳へ書く 3 か所（src/lib/paid-check/ledger.ts・
--   src/lib/observatory/priority-retest.ts の 2 文）を対象なしの `ON CONFLICT DO NOTHING` にしたコードを本番に出し、
--   その後でこの SQL を流す。対象なしの形は、この SQL の前でも後でも通る。
--
-- 変えること:
--   1. payment_key 列を足す（NULL 可。古い行と、payment_key を持たない経路の行は NULL のまま）
--   2. payment_key の一意（NULL でない行だけ）
--   3. payment_key が NULL の行どうしは、従来どおり tx で一意（priority-retest の「同じ tx の 2 回目は reused」はこれで続く）
--   4. tx だけの一意制約を外す。名前は作り方で違う（SQL の `UNIQUE` は x402_overage_payments_tx_key、drizzle の push は
--      x402_overage_payments_tx_unique。2026-12-10 に手元の 2 つの DB で実測）ので、名前を決め打ちせず tx 1 列の一意制約を全部外す。
-- 何度流しても同じ。本番へはオーナー承認のあと: select current_database() が vouch であることを確かめ、
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-11-ledger-payment-key.sql

BEGIN;
SET LOCAL lock_timeout = '3s';

ALTER TABLE x402_overage_payments ADD COLUMN IF NOT EXISTS payment_key text;

CREATE UNIQUE INDEX IF NOT EXISTS x402_overage_payments_payment_key_uq
  ON x402_overage_payments (payment_key) WHERE payment_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS x402_overage_payments_tx_legacy_uq
  ON x402_overage_payments (tx) WHERE payment_key IS NULL;

DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT con.conname
    FROM pg_constraint con
    WHERE con.conrelid = 'x402_overage_payments'::regclass
      AND con.contype = 'u'
      AND array_length(con.conkey, 1) = 1
      AND con.conkey[1] = (SELECT attnum FROM pg_attribute WHERE attrelid = 'x402_overage_payments'::regclass AND attname = 'tx')
  LOOP
    EXECUTE format('ALTER TABLE x402_overage_payments DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

COMMIT;
