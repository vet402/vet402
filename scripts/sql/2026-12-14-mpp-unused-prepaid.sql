-- 鍵なしの日の上限を超えた decision の 1 回払いを MPP（Solana の USDC・先払い）で受けたのに、判定を返せなかった支払い（2026-12-14 特命A 案1）。
-- MPP は払い手が先に送金するので、5xx・時間切れ・判定なしのときもお金は vet402 の recipient に届いている。その支払いを「未使用の先払い」として
-- 1 行残し、申し出により手で返金する（自動では送金しない）。同じ署名は mpp_used_signatures で使い済みにするので、残った行と答えの二重取りは無い。
-- 返金は、送金の前に refunded_at、後に refund_tx を手で埋める（2026-12-23・docs/INCIDENT_RUNBOOK.md §12）。返金前の行は、同じ支払いで答えを返すと消える。本番へはオーナーがこのファイルを流す。値段・payTo・recipient・network は変えない。
-- 表が無いあいだは行を書けないので、署名も使い済みにならない（overage-payment.ts。同じ署名で送り直せる）。

CREATE TABLE IF NOT EXISTS mpp_unused_prepaid (
  signature text PRIMARY KEY,
  network text NOT NULL,
  payer text,
  recipient text NOT NULL,
  amount_atomic text NOT NULL,
  route text NOT NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  refunded_at timestamptz,
  refund_tx text
);

CREATE INDEX IF NOT EXISTS mpp_unused_prepaid_open_idx ON mpp_unused_prepaid (created_at) WHERE refunded_at IS NULL;
