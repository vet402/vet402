-- vet402 2026-12-29 — 鍵ありの一括の判定（POST /api/v1/check/batch）の件数を、日・鍵・チェーンで数える。
--
-- コードより先に流す。足すのは列2つだけで、何度流しても同じ。今ある列・行・主キーは変えない。
-- 旧コードはこの列を読まず、INSERT も列名を並べているので、そのまま動く（既定 0）。
-- 戻し方: ALTER TABLE decision_usage_daily DROP COLUMN batch_count;
--         ALTER TABLE decision_usage_monthly_published DROP COLUMN batch_calls;
--
-- Apply with:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-29-batch-usage-count.sql

BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE decision_usage_daily ADD COLUMN IF NOT EXISTS batch_count bigint NOT NULL DEFAULT 0;
ALTER TABLE decision_usage_monthly_published ADD COLUMN IF NOT EXISTS batch_calls bigint NOT NULL DEFAULT 0;
COMMIT;