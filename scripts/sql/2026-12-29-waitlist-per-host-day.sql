-- 2026-12-29 申し込み（waitlist_entries）の一意を、(メール, 種類) から (メール, 種類, host, UTC の日) に変える。
-- 今は同じメールの 2 通目が、別の host でも、次の月でも、書かれないまま 201 Recorded になる。売り手枠の「期間ごとに 1 回、
-- フォームの申し込みを列に入れる」も、同じメールの人の次の期間では働かない。
-- 同じ日に同じ host を 2 回送った時だけ 1 行にまとめる（二度押し）。
--
-- 行は変えない・消さない。古い一意は新しい一意より厳しいので、今の行は必ず新しい索引に入る。
-- 今のコードでも新しいコードでも動く: route の ON CONFLICT DO NOTHING は相手の索引を名指ししていない。
-- required.json がこの索引を求めるので、デプロイの前に当てる。
--
-- 本番で流す前に打つ確認（読むだけ）:
--   SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'waitlist_entries';
--   SELECT count(*) FROM waitlist_entries;
-- 戻し方: 同じメールと種類の行が 2 つ以上できる前なら、この順で
--   CREATE UNIQUE INDEX waitlist_email_interest_unique ON waitlist_entries (email, interest);
--   DROP INDEX waitlist_email_interest_host_day_unique;

BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE UNIQUE INDEX IF NOT EXISTS waitlist_email_interest_host_day_unique
  ON waitlist_entries (
    email,
    interest,
    (CASE WHEN note LIKE 'host=%' THEN split_part(note, chr(10), 1) ELSE '' END),
    ((created_at AT TIME ZONE 'UTC')::date)
  );
DROP INDEX IF EXISTS waitlist_email_interest_unique;

COMMIT;
