-- 2026-12-30 承認払い（payment_approval_requests）の索引を1つ足す。
-- 財布の確認と署名の時に、同じ財布が同じ買い物を別の網（Base と Celo）で承認済みかを見る。索引が無いと全行を読む。
--   payer_address: その財布の新しい承認を引く。
-- まだ署名の無い依頼は、前からある payment_approval_requests_expires_idx（期限）で引く。URL の索引は要らない（同じ買い物かは purchase-key.ts が決める）。
--
-- 足すだけ。行・列・関数は変えない。索引が無くても答えは同じで、行が増えた時に遅くなるだけ。
-- 当てる順: APPROVAL_CELO_ENABLED を点ける前。required.json は、旗が点いている時だけこの索引を求める。
--
-- CREATE INDEX CONCURRENTLY は transaction の中では動かない（BEGIN を付けない・psql の -1 を付けない）。
-- 本番で流した後に打つ確認（読むだけ。indisvalid = true）:
--   SELECT indexrelid::regclass, indisvalid FROM pg_index WHERE indrelid = 'payment_approval_requests'::regclass;
-- 途中で失敗すると indisvalid = false の索引が残り、IF NOT EXISTS は作り直さない。その索引を DROP INDEX CONCURRENTLY してから流し直す。
-- 戻し方:
--   DROP INDEX CONCURRENTLY IF EXISTS payment_approval_requests_payer_approved_idx;

CREATE INDEX CONCURRENTLY IF NOT EXISTS payment_approval_requests_payer_approved_idx
  ON payment_approval_requests (payer_address, approved_at)
  WHERE status = 'approved';
