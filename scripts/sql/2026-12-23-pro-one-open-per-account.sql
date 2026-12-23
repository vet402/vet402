-- 2026-12-23 監査 中4: Pro（鍵つき・鍵なし）の開いた支払い（received・settling・pending）を、口座ごとに 1 つに限る。
-- 同じ財布の 2 つの署名が同時に来ても、2 本目の行は入らず、settle に進まない（売り手枠の one_open_per_host と同じ形）。
--
-- 足すだけ。表の列・行・関数は変えない。今のコードでも新しいコードでも動く:
--   今のコード  2 本目の INSERT は ON CONFLICT DO NOTHING で入らず、503（課金なし）か待ちを返す
--   新しいコード この索引が無くても、settle の直前に同じ口座のほかの行を読んで止まる。索引はその後ろの関所
-- だから、当てるのはデプロイの前でも後でもよい。
--
-- 本番で流す前に打つ確認（読むだけ）:
--   SELECT to_regclass('public.payment_authorizations_one_open_pro_per_account') AS open_gate;  -- NULL なら初回
--   SELECT binding_value, count(*) AS open_rows FROM payment_authorizations
--   WHERE product = 'pro_usdc' AND binding_kind = 'account' AND state IN ('received', 'settling', 'pending')
--   GROUP BY binding_value HAVING count(*) > 1;   -- 0 行であること（1 行でもあれば下の DO が止める）

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $$
DECLARE
  dup_accounts integer;
BEGIN
  SELECT count(*) INTO dup_accounts
  FROM (
    SELECT 1 FROM payment_authorizations
    WHERE product = 'pro_usdc' AND binding_kind = 'account' AND state IN ('received', 'settling', 'pending')
    GROUP BY binding_value HAVING count(*) > 1
  ) d;
  IF dup_accounts > 0 THEN
    RAISE EXCEPTION 'pro_usdc: % account(s) have more than one open payment row', dup_accounts
      USING HINT = 'Nothing was changed. Run the cron that resolves open Pro rows until each account has at most one row in received, settling or pending, then run this file again. Do not delete rows by hand: a pending row may be paid.';
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS payment_authorizations_one_open_pro_per_account
  ON payment_authorizations (binding_value)
  WHERE product = 'pro_usdc' AND binding_kind = 'account' AND state IN ('received', 'settling', 'pending');

COMMIT;
