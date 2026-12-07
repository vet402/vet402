-- 作って 72 時間たっても使われていない API 鍵の持ち主へ送る、1 回だけの案内メールの記録（src/lib/onboarding/dormant-key-mail.ts）。
-- 2026-12-08 Takeshi 承認（仮説 H-DORMANT-KEY-MAIL）。加算的・冪等。本番へは psql -v ON_ERROR_STOP=1 -f で流す（先に select current_database() = vouch）。
-- owner_id は api_keys.user_id（= accounts.id）。主キーなので 1 人に 1 行＝生涯 1 通。送る前に INSERT … ON CONFLICT DO NOTHING で枠を取る。
-- sent_at が NULL の行は「枠を取ったが送れたか未確定」。送信の失敗は行を消して次回に回す。
-- 宛先のメールアドレス・本文・鍵の値は持たない。アカウントを消すときに一緒に消す（docs/operations/account-deletion.md）。
CREATE TABLE IF NOT EXISTS key_onboarding_mail (
  owner_id uuid PRIMARY KEY,
  api_key_id uuid NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  message_id text
);
