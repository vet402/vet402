-- 鍵なし Pro（2026-12-12）。本番にはまだ流さない。オーナーが本番の前に止めて見る。
-- 値段・payTo・network・asset は変えない。このファイルは財布と口座の結びつきと、
-- 取り戻し署名の使用済み印だけを足す。鍵の平文は置かない（api_keys.key_hash だけ）。
--
-- 順序: accounts がある DB で流す。支払いは既存の payment_authorizations（product pro_usdc）を使う。
-- 何度流しても同じ。
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-12-pro-keyless.sql

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS pro_keyless_wallets (
  payer text PRIMARY KEY,
  account_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pro_keyless_wallets_payer_check CHECK (payer ~ '^0x[0-9a-f]{40}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS pro_keyless_wallets_account_id_unique
  ON pro_keyless_wallets (account_id);

CREATE TABLE IF NOT EXISTS pro_keyless_recovery_uses (
  message_hash text PRIMARY KEY,
  payer text NOT NULL,
  purpose text NOT NULL,
  issued_at timestamptz NOT NULL,
  used_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pro_keyless_recovery_uses_message_hash_check CHECK (message_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT pro_keyless_recovery_uses_payer_check CHECK (payer ~ '^0x[0-9a-f]{40}$')
);

COMMIT;
