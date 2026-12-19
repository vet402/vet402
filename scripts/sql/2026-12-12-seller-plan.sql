-- 売り手枠（29 / 99 / 299 USDC・30 日・2026-12-12）。本番にはまだ流さない。オーナーが本番の前に止めて見る。
-- 追加のみ。既存の payment_authorizations は変えない（product と binding の制約を広げない）。
-- 何度流しても同じ。表が既にあるときは CREATE を飛ばす。
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-12-seller-plan.sql
--
-- 本番で流す前に打つ確認（読むだけ。2026-12-14 再監査 新6）。1 本目が auth_table NULL なら初回で、2 本目は打たなくてよい:
--   SELECT to_regclass('public.seller_plan_authorizations') AS auth_table,
--          to_regclass('public.seller_plan_authorizations_one_open_per_host') AS open_gate;
--   SELECT host, count(*) AS open_rows, array_agg(state || ':' || payer || ':' || nonce) AS rows
--   FROM seller_plan_authorizations WHERE state IN ('received', 'settling', 'pending')
--   GROUP BY host HAVING count(*) > 1;            -- 0 行であること（1 行でもあれば下の DO が止める）
--
-- 値段・payTo・network はコードの固定値と同じ。payTo は packages/rwa/addresses.ts の RWA_PAY_TO。
-- 台帳は既存の x402_overage_payments（route seller:plan-30d）。このファイルでは作らない。

BEGIN;
SET LOCAL lock_timeout = '3s';

-- 2026-12-14 再監査 新6: 同じ host に開いた行（received・settling・pending）が 2 つ以上あると、下の部分一意索引が作れない。
-- 先に数えて、あればここで止める（索引の途中のエラーより分かりやすく、何もしないで終わる）。
DO $$
DECLARE
  dup_hosts text;
BEGIN
  IF to_regclass('public.seller_plan_authorizations') IS NOT NULL THEN
    SELECT string_agg(host || ' (' || n || ')', ', ') INTO dup_hosts
    FROM (
      SELECT host, count(*) AS n FROM seller_plan_authorizations
      WHERE state IN ('received', 'settling', 'pending')
      GROUP BY host HAVING count(*) > 1
    ) d;
    IF dup_hosts IS NOT NULL THEN
      RAISE EXCEPTION 'seller_plan: these hosts have more than one open payment row: %', dup_hosts
        USING HINT = 'Nothing was changed. Run the cron /api/cron/seller-plan-open-rows (or read each row on chain) until each host has at most one row in received, settling or pending, then run this file again. Do not delete rows by hand: a pending row may be paid.';
    END IF;
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS seller_plan_challenges (
  host text NOT NULL,
  token_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (host, token_hash),
  CONSTRAINT seller_plan_challenges_host_check CHECK (
    host ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$' AND position('..' in host) = 0 AND char_length(host) <= 253
  ),
  CONSTRAINT seller_plan_challenges_token_hash_check CHECK (token_hash ~ '^[0-9a-f]{64}$')
);

CREATE TABLE IF NOT EXISTS seller_plan_proofs (
  host text PRIMARY KEY,
  proven_at timestamptz NOT NULL DEFAULT now(),
  method text NOT NULL DEFAULT 'well_known',
  CONSTRAINT seller_plan_proofs_host_check CHECK (
    host ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$' AND position('..' in host) = 0 AND char_length(host) <= 253
  ),
  CONSTRAINT seller_plan_proofs_method_check CHECK (method = 'well_known')
);
ALTER TABLE seller_plan_proofs ADD COLUMN IF NOT EXISTS token_hash text;

CREATE TABLE IF NOT EXISTS seller_plan_grants (
  host text PRIMARY KEY,
  period_end timestamptz NOT NULL,
  payer text NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  tier text NOT NULL,
  amount_atomic numeric NOT NULL,
  CONSTRAINT seller_plan_grants_host_check CHECK (
    host ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$' AND position('..' in host) = 0 AND char_length(host) <= 253
  ),
  CONSTRAINT seller_plan_grants_payer_check CHECK (payer ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT seller_plan_grants_tier_check CHECK (tier IN ('29', '99', '299')),
  CONSTRAINT seller_plan_grants_amount_check CHECK (amount_atomic IN (29000000, 99000000, 299000000))
);

CREATE TABLE IF NOT EXISTS seller_plan_authorizations (
  network text NOT NULL,
  payer text NOT NULL,
  nonce text NOT NULL,
  auth_hash text NOT NULL,
  host text NOT NULL,
  state text NOT NULL,
  tx text,
  payment_response text,
  failure_reason text,
  fulfilled_at timestamptz,
  settle_calls integer NOT NULL DEFAULT 0,
  pay_to text NOT NULL,
  value_atomic numeric NOT NULL,
  tier text NOT NULL,
  valid_after bigint NOT NULL,
  valid_before bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (network, payer, nonce),
  CONSTRAINT seller_plan_authorizations_network_check CHECK (network = 'eip155:8453'),
  CONSTRAINT seller_plan_authorizations_payer_check CHECK (payer ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT seller_plan_authorizations_nonce_check CHECK (nonce ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT seller_plan_authorizations_host_check CHECK (
    host ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$' AND position('..' in host) = 0 AND char_length(host) <= 253
  ),
  CONSTRAINT seller_plan_authorizations_state_check CHECK (
    state IN ('received', 'settling', 'pending', 'released', 'settled', 'failed')
  ),
  CONSTRAINT seller_plan_authorizations_pay_to_check CHECK (pay_to = '0x6777e11fb0a7917b8110b7dab9188aa3f6d23986'),
  CONSTRAINT seller_plan_authorizations_value_check CHECK (value_atomic IN (29000000, 99000000, 299000000)),
  CONSTRAINT seller_plan_authorizations_tier_check CHECK (tier IN ('29', '99', '299'))
);

-- 一度流した古い形（99 だけ）にも足す。CREATE を飛ばしたときのための追加だけ。
ALTER TABLE seller_plan_authorizations ADD COLUMN IF NOT EXISTS tier text;
ALTER TABLE seller_plan_grants ADD COLUMN IF NOT EXISTS tier text;
ALTER TABLE seller_plan_grants ADD COLUMN IF NOT EXISTS amount_atomic numeric;
UPDATE seller_plan_authorizations SET tier = '99' WHERE tier IS NULL;
UPDATE seller_plan_grants SET tier = '99' WHERE tier IS NULL;
UPDATE seller_plan_grants SET amount_atomic = 99000000 WHERE amount_atomic IS NULL;
ALTER TABLE seller_plan_authorizations ALTER COLUMN tier SET NOT NULL;
ALTER TABLE seller_plan_grants ALTER COLUMN tier SET NOT NULL;
ALTER TABLE seller_plan_grants ALTER COLUMN amount_atomic SET NOT NULL;
ALTER TABLE seller_plan_authorizations DROP CONSTRAINT IF EXISTS seller_plan_authorizations_value_check;
ALTER TABLE seller_plan_authorizations
  ADD CONSTRAINT seller_plan_authorizations_value_check CHECK (value_atomic IN (29000000, 99000000, 299000000));
ALTER TABLE seller_plan_authorizations DROP CONSTRAINT IF EXISTS seller_plan_authorizations_tier_check;
ALTER TABLE seller_plan_authorizations
  ADD CONSTRAINT seller_plan_authorizations_tier_check CHECK (tier IN ('29', '99', '299'));
ALTER TABLE seller_plan_grants DROP CONSTRAINT IF EXISTS seller_plan_grants_tier_check;
ALTER TABLE seller_plan_grants
  ADD CONSTRAINT seller_plan_grants_tier_check CHECK (tier IN ('29', '99', '299'));
ALTER TABLE seller_plan_grants DROP CONSTRAINT IF EXISTS seller_plan_grants_amount_check;
ALTER TABLE seller_plan_grants
  ADD CONSTRAINT seller_plan_grants_amount_check CHECK (amount_atomic IN (29000000, 99000000, 299000000));

-- 2026-12-14 監査 中5: 1 host に期限内のトークンを複数持てるようにする（発行で他人のトークンを上書きしない）。
-- 古い形（host だけの主キー）にも流せる。何度流しても同じ。
ALTER TABLE seller_plan_challenges DROP CONSTRAINT IF EXISTS seller_plan_challenges_pkey;
ALTER TABLE seller_plan_challenges ADD CONSTRAINT seller_plan_challenges_pkey PRIMARY KEY (host, token_hash);

-- 2026-12-14 再監査: 同じ host に新しい署名が同時に 2 本来ても、開いた行（received・settling・pending）は host ごとに 1 つ。
-- 2 本目の INSERT は ON CONFLICT DO NOTHING で入らず、settle に進まない（seller-plan-core が 409 を返す）。
CREATE UNIQUE INDEX IF NOT EXISTS seller_plan_authorizations_one_open_per_host
  ON seller_plan_authorizations (host) WHERE state IN ('received', 'settling', 'pending');

-- 2026-12-20: browser already-paid refusal records the unused nonce so a later headerless POST cannot settle it.
CREATE TABLE IF NOT EXISTS seller_plan_browser_refused_nonces (
  network text NOT NULL,
  payer text NOT NULL,
  nonce text NOT NULL,
  host text NOT NULL,
  refused_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (network, payer, nonce),
  CONSTRAINT seller_plan_browser_refused_nonces_network_check CHECK (network = 'eip155:8453'),
  CONSTRAINT seller_plan_browser_refused_nonces_payer_check CHECK (payer ~ '^0x[0-9a-f]{40}$'),
  CONSTRAINT seller_plan_browser_refused_nonces_nonce_check CHECK (nonce ~ '^0x[0-9a-f]{64}$'),
  CONSTRAINT seller_plan_browser_refused_nonces_host_check CHECK (
    host ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$' AND position('..' in host) = 0 AND char_length(host) <= 253
  )
);

COMMIT;
