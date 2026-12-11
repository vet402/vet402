-- 2026-12-12: payment_authorizations_guard だけを置き換える。
--
-- 2026-12-11-payment-core.sql は本番に流し済み。あのファイルを書き換えても、
-- 本番の関数は CREATE されたときの本文のままなので、変更はこのファイルで流す。
-- 先に 2026-12-11-payment-core.sql（関数とトリガーがあること）。
--
-- 変えるのは released → settling だけ。pro_usdc かつ valid_before がデータベースの今より先のとき許す
-- （同じ署名の送り直し）。行は更新しない。トリガーの付け替えもしない。
-- 何度流しても同じ。
-- 本番へはオーナー承認のあと:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-12-payment-core-released-resend.sql

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION payment_authorizations_guard() RETURNS trigger AS $$
DECLARE
  allowed boolean;
  settled_free constant text[] := ARRAY['fulfilled_at', 'chain_confirmed_at', 'last_error', 'updated_at'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment_authorizations: DELETE refused (rule 1)';
  END IF;

  IF (NEW.network, NEW.payer, NEW.nonce, NEW.auth_hash, NEW.pay_to, NEW.asset, NEW.value_atomic, NEW.valid_after, NEW.valid_before,
      NEW.binding_kind, NEW.binding_value, NEW.api_key_id, NEW.product, NEW.rail, NEW.facilitator, NEW.settle_body, NEW.origin, NEW.created_at)
     IS DISTINCT FROM
     (OLD.network, OLD.payer, OLD.nonce, OLD.auth_hash, OLD.pay_to, OLD.asset, OLD.value_atomic, OLD.valid_after, OLD.valid_before,
      OLD.binding_kind, OLD.binding_value, OLD.api_key_id, OLD.product, OLD.rail, OLD.facilitator, OLD.settle_body, OLD.origin, OLD.created_at) THEN
    RAISE EXCEPTION 'payment_authorizations: fixed column changed (rule 2)';
  END IF;

  IF OLD.state = 'failed' THEN
    RAISE EXCEPTION 'payment_authorizations: failed is final (rule 3)';
  END IF;

  IF OLD.state = 'settled' THEN
    IF (to_jsonb(NEW) - settled_free) IS DISTINCT FROM (to_jsonb(OLD) - settled_free)
       OR (OLD.fulfilled_at IS NOT NULL AND NEW.fulfilled_at IS DISTINCT FROM OLD.fulfilled_at)
       OR (OLD.chain_confirmed_at IS NOT NULL AND NEW.chain_confirmed_at IS DISTINCT FROM OLD.chain_confirmed_at) THEN
      RAISE EXCEPTION 'payment_authorizations: settled is final (rule 3)';
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
  END IF;

  IF NEW.state <> OLD.state OR (OLD.state = 'settling' AND NEW.lease_token IS DISTINCT FROM OLD.lease_token) THEN
    allowed := (OLD.state, NEW.state) IN (
      ('received', 'settling'), ('received', 'released'), ('received', 'settled'), ('received', 'failed'),
      ('settling', 'settling'), ('settling', 'pending'), ('settling', 'released'), ('settling', 'settled'), ('settling', 'failed'),
      ('pending', 'settling'), ('pending', 'settled'), ('pending', 'failed'),
      ('released', 'settled'), ('released', 'failed'))
      OR (OLD.state = 'released' AND NEW.state = 'settling'
          AND OLD.product = 'pro_usdc'
          AND OLD.valid_before > extract(epoch FROM now()));
    IF NOT allowed THEN
      RAISE EXCEPTION 'payment_authorizations: % -> % refused (rule 4)', OLD.state, NEW.state;
    END IF;
    IF OLD.state = 'settling' AND NEW.state = 'settling' AND OLD.lease_until > now() THEN
      RAISE EXCEPTION 'payment_authorizations: live lease taken over (rule 7)';
    END IF;
  END IF;

  IF NEW.settle_calls < OLD.settle_calls OR NEW.unresolved_calls < OLD.unresolved_calls THEN
    RAISE EXCEPTION 'payment_authorizations: call counters went down (rule 5)';
  END IF;
  IF NEW.settle_calls > OLD.settle_calls
     AND NOT (OLD.state = 'settling' AND NEW.state = 'settling' AND NEW.lease_token = OLD.lease_token AND OLD.lease_until > now()) THEN
    RAISE EXCEPTION 'payment_authorizations: settle_calls raised without a live lease (rule 5)';
  END IF;

  IF (OLD.first_sent_at IS NOT NULL AND NEW.first_sent_at IS DISTINCT FROM OLD.first_sent_at)
     OR (OLD.facilitator_payment_id IS NOT NULL AND NEW.facilitator_payment_id IS DISTINCT FROM OLD.facilitator_payment_id)
     OR (OLD.payment_response IS NOT NULL AND NEW.payment_response IS DISTINCT FROM OLD.payment_response) THEN
    RAISE EXCEPTION 'payment_authorizations: write-once column changed (rule 6)';
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

COMMIT;
