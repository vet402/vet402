-- 2026-12-08: 管理操作の記録（監査 round 2・F セキュリティ「追記だけの admin_actions 表」）。
--
-- 表: admin_actions（src/lib/db/schema.ts の adminActions と同じ列）。src/lib/admin/admin-actions.ts が 1 行ずつ足す。
-- 書くのは ADMIN_SECRET で通る経路のうち、本当に書き込むものだけ:
--   POST /api/admin/spending-halt（l1_spending_halt の停止・再開）
--   POST /api/admin/global-lists（全体の blacklist に足す）／DELETE /api/admin/global-lists（外す）
-- 列: いつ（occurred_at）・誰（actor = 運用者が名乗った名前。鍵は ADMIN_SECRET 1 本なので本人の証明ではない）・
--     何を（action）・対象（target）・中身（detail = 理由や新しい値）・どこから（ip_hash = IP の鍵つきハッシュ。生の IP は置かない）。
-- 追記だけ: UPDATE・DELETE・TRUNCATE はトリガで拒む。元の行を消さない・書き換えない。
-- 追加だけ（CREATE … IF NOT EXISTS / CREATE OR REPLACE）。既存の表は触らない。何度流しても同じ。
-- 旧コードのまま当てても安全: 旧コードはこの表を読まず書かない。
-- 当てるまでの間も管理操作そのものは動く（記録だけ落ち、応答の admin_action_logged が false・サーバーログに admin.actions.write）。
-- 本番へは DDL のオーナー承認のあと: 先に select current_database() が vouch であることを確かめ、
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-08-admin-actions.sql

CREATE TABLE IF NOT EXISTS admin_actions (
  id bigserial PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor text NOT NULL CHECK (length(actor) BETWEEN 1 AND 100),
  action text NOT NULL CHECK (action IN ('spending_halt.set', 'global_blacklist.add', 'global_blacklist.remove')),
  target text NOT NULL CHECK (length(target) BETWEEN 1 AND 200),
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip_hash text
);

CREATE INDEX IF NOT EXISTS admin_actions_occurred_idx ON admin_actions (occurred_at);
CREATE INDEX IF NOT EXISTS admin_actions_target_idx ON admin_actions (target, occurred_at);

CREATE OR REPLACE FUNCTION admin_actions_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'admin_actions is append-only (% refused)', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS admin_actions_no_update_delete ON admin_actions;
CREATE TRIGGER admin_actions_no_update_delete
  BEFORE UPDATE OR DELETE ON admin_actions
  FOR EACH ROW EXECUTE FUNCTION admin_actions_append_only();

DROP TRIGGER IF EXISTS admin_actions_no_truncate ON admin_actions;
CREATE TRIGGER admin_actions_no_truncate
  BEFORE TRUNCATE ON admin_actions
  FOR EACH STATEMENT EXECUTE FUNCTION admin_actions_append_only();
