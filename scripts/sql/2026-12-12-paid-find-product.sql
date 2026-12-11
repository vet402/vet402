-- 2026-12-12: payment_authorizations.product に paid_find を足す。
-- 2026-12-11 の CREATE をすでに流したデータベースは CHECK が ('paid_check', 'pro_usdc') のままなので、制約を置き換える。
-- 新しいデータベースの CREATE も同じ集合を持つ。2 回流しても通る。
ALTER TABLE payment_authorizations DROP CONSTRAINT IF EXISTS payment_authorizations_product_check;
ALTER TABLE payment_authorizations
  ADD CONSTRAINT payment_authorizations_product_check
  CHECK (product IN ('paid_check', 'pro_usdc', 'paid_find'));
