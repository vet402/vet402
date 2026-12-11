-- 2026-12-11 D1 B2: 支払いの芯の表 payment_authorizations と、それを守るトリガー、解決の記録 payment_resolve_runs。
--
-- 【順序】コードが先、この SQL が後（この SQL は 2026-12-11-ledger-payment-key.sql の後に流す）。
--   芯を使うコード（src/lib/payments/core/）は、この表と x402_overage_payments.payment_key の両方が DB にあると
--   確かめられたときだけ芯を通る（src/lib/payments/core/store-pg.ts の paymentCoreSchemaReady）。無ければ main と同じ
--   旧経路で答える。だからコードを先に出してよく、この SQL を流した時点から行と台帳が芯で書かれる。
--   逆に、payment_key の SQL より先にこの SQL を流すと、payment_key 列が無いので settled を書くたびに rule 9 の検査が
--   落ちる（plpgsql は作成時に列を確かめない）。コードは両方が揃うまで芯を通らないが、順序はこのとおりにする。
--
-- 守る規則（src/lib/payments/core/machine.ts の表と同じ。tests/payments-core.pg.test.ts で固定）:
--   1. DELETE と TRUNCATE を拒む
--   2. 同一性・auth_hash・pay_to・asset・value・窓・binding・product・rail・facilitator・settle_body・origin・created_at は変えない
--   3. failed は何も変えない。settled は fulfilled_at・chain_confirmed_at を NULL から 1 回だけ、last_error・updated_at だけ変えてよい
--   4. 遷移は machine.ts の表だけ。released → settling は pro_usdc かつ valid_before が今より先のときだけ（同じ署名の送り直し）
--   5. settle_calls・unresolved_calls は減らない。settle_calls を増やせるのは、切れていないリースを持つ要求だけ
--   6. first_sent_at・facilitator_payment_id・payment_response は一度入ったら変えない
--   7. settling → settling（リースの引き継ぎ）は、元のリースが切れているときだけ
--   8. released には unresolved_calls = 0 が要る（送った結果が分からない回があれば charged:false と言えない）
--   9. 文の終わりに、settled の行の payment_key が台帳に無ければ例外（遅延の制約トリガー）
-- 何度流しても同じ。本番へはオーナー承認のあと:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-11-payment-core.sql

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS payment_authorizations (
  network text NOT NULL,
  payer text NOT NULL,
  nonce text NOT NULL,
  rail text NOT NULL CONSTRAINT payment_authorizations_rail_check CHECK (rail IN ('x402_exact', 'mpp_push', 'mpp_pull')),
  product text NOT NULL CONSTRAINT payment_authorizations_product_check CHECK (product IN ('paid_check', 'pro_usdc')),
  facilitator text NOT NULL CONSTRAINT payment_authorizations_facilitator_check CHECK (facilitator IN ('cdp', 'circle', 'none')),
  auth_hash text NOT NULL,
  pay_to text NOT NULL,
  asset text NOT NULL,
  value_atomic numeric(78, 0) NOT NULL CONSTRAINT payment_authorizations_value_check CHECK (value_atomic > 0),
  valid_after bigint,
  valid_before bigint,
  binding_kind text NOT NULL CONSTRAINT payment_authorizations_binding_kind_check CHECK (binding_kind IN ('target', 'account')),
  binding_value text NOT NULL,
  api_key_id uuid,
  settle_body text,
  origin text NOT NULL CONSTRAINT payment_authorizations_origin_check CHECK (origin IN ('request', 'first_sight')),
  state text NOT NULL CONSTRAINT payment_authorizations_state_check
    CHECK (state IN ('received', 'settling', 'pending', 'released', 'settled', 'failed')),
  settle_calls integer NOT NULL DEFAULT 0 CONSTRAINT payment_authorizations_settle_calls_check CHECK (settle_calls BETWEEN 0 AND 4),
  unresolved_calls integer NOT NULL DEFAULT 0 CONSTRAINT payment_authorizations_unresolved_calls_check CHECK (unresolved_calls >= 0),
  first_sent_at timestamptz,
  facilitator_payment_id text,
  facilitator_tx text,
  payment_response text,
  lease_token uuid,
  lease_until timestamptz,
  tx text,
  evidence text CONSTRAINT payment_authorizations_evidence_check CHECK (evidence IN ('chain_pair', 'facilitator_tx')),
  chain_confirmed_at timestamptz,
  failure_reason text CONSTRAINT payment_authorizations_failure_reason_check
    CHECK (failure_reason IN ('expired_unused', 'canceled', 'used_elsewhere')),
  release_reason text,
  last_error text,
  last_chain_check_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  failed_at timestamptz,
  released_at timestamptz,
  fulfilled_at timestamptz,
  CONSTRAINT payment_authorizations_pkey PRIMARY KEY (network, payer, nonce),
  CONSTRAINT payment_authorizations_evm_identity_check
    CHECK (network NOT LIKE 'eip155:%' OR (payer ~ '^0x[0-9a-f]{40}$' AND nonce ~ '^0x[0-9a-f]{64}$')),
  CONSTRAINT payment_authorizations_window_check
    CHECK (network NOT LIKE 'eip155:%' OR (valid_after IS NOT NULL AND valid_before IS NOT NULL AND valid_before > valid_after)),
  CONSTRAINT payment_authorizations_settled_tx_check CHECK ((state = 'settled') = (tx IS NOT NULL)),
  CONSTRAINT payment_authorizations_settled_check CHECK (state <> 'settled' OR (evidence IS NOT NULL AND settled_at IS NOT NULL)),
  CONSTRAINT payment_authorizations_failed_check CHECK (state <> 'failed' OR (failure_reason IS NOT NULL AND failed_at IS NOT NULL)),
  CONSTRAINT payment_authorizations_released_check
    CHECK (state <> 'released' OR (release_reason IS NOT NULL AND released_at IS NOT NULL AND unresolved_calls = 0)),
  CONSTRAINT payment_authorizations_lease_check CHECK ((state = 'settling') = (lease_token IS NOT NULL AND lease_until IS NOT NULL)),
  CONSTRAINT payment_authorizations_fulfilled_check CHECK (fulfilled_at IS NULL OR state IN ('settled', 'pending'))
);

CREATE INDEX IF NOT EXISTS payment_authorizations_open_idx ON payment_authorizations (updated_at)
  WHERE state IN ('received', 'settling', 'pending', 'released');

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

DROP TRIGGER IF EXISTS payment_authorizations_guard ON payment_authorizations;
CREATE TRIGGER payment_authorizations_guard
  BEFORE UPDATE OR DELETE ON payment_authorizations
  FOR EACH ROW EXECUTE FUNCTION payment_authorizations_guard();

CREATE OR REPLACE FUNCTION payment_authorizations_no_truncate() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'payment_authorizations: TRUNCATE refused (rule 1)';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS payment_authorizations_no_truncate ON payment_authorizations;
CREATE TRIGGER payment_authorizations_no_truncate
  BEFORE TRUNCATE ON payment_authorizations
  FOR EACH STATEMENT EXECUTE FUNCTION payment_authorizations_no_truncate();

-- rule 9: settled なら台帳あり。文の終わり（遅延）に確かめるので、settled と台帳を 1 つの文で書けば通り、台帳だけが落ちれば文全体が戻る。
CREATE OR REPLACE FUNCTION payment_authorizations_ledger_check() RETURNS trigger AS $$
BEGIN
  IF NEW.state = 'settled' AND NOT EXISTS (
    SELECT 1 FROM x402_overage_payments WHERE payment_key = NEW.network || ':' || NEW.payer || ':' || NEW.nonce
  ) THEN
    RAISE EXCEPTION 'payment_authorizations: settled without a ledger row (rule 9)';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS payment_authorizations_ledger ON payment_authorizations;
CREATE CONSTRAINT TRIGGER payment_authorizations_ledger
  AFTER INSERT OR UPDATE OF state ON payment_authorizations
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION payment_authorizations_ledger_check();

CREATE TABLE IF NOT EXISTS payment_resolve_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  ok boolean,
  examined integer,
  settled integer,
  failed integer,
  overdue_unknown integer,
  inflow_unmatched integer,
  detail jsonb
);

COMMIT;
