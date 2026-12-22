-- 2026-12-22 費用の第2段 P4: owner_agents の行数を 1 行の表（owner_agents_count）に持つ。
--
-- /erc-8004 の照合（src/lib/observatory/erc8004-match.ts の ERC8004_MATCH_SQL）は scannedAgents のために
-- 毎回 owner_agents（約 119 万行）を全部数えていた。行数は owner_agents の文ごとのトリガーが足し引きするので、
-- 書き手（索引の cron・手作業の SQL・TRUNCATE）を問わず count(*) と同じ値になる。
-- 読み手は行が無ければ今どおり count(*) を数える（この SQL を当てる前に新しいコードが出ても答えは変わらない）。
--
-- 当てる順: どちらが先でもよい。表だけなら drizzle の schema（ownerAgentsCount）にもある。トリガーと初めの値はここだけ。
-- 何度流しても同じ（CREATE TABLE IF NOT EXISTS・CREATE OR REPLACE FUNCTION・CREATE OR REPLACE TRIGGER（PG 14 以上。本番は 17.12）・
-- 初めの値は数え直し）。
-- ロック: owner_agents に取るのは SHARE ROW EXCLUSIVE だけ（LOCK TABLE と CREATE OR REPLACE TRIGGER の両方）。書き込みは
-- COMMIT まで待たせるが、読みは止めない（初めの値の count(*) の間・約 1 秒）。DROP TRIGGER（ACCESS EXCLUSIVE＝読みも止める）は
-- 使わない。lock_timeout 3 秒: 長い書き込みが握っていてロックが取れなければ、後ろに並んだ読みを待たせ続けずにこの SQL が失敗して
-- 全部戻る（何も変わらない）。その時は時間を置いて流し直す。
--
-- 戻し方（トリガーを外し、表を消す。読み手は行が無いので count(*) に戻る）:
--   psql "$DATABASE_URL" <<'SQL'
--   BEGIN;
--   DROP TRIGGER IF EXISTS owner_agents_count_ins ON owner_agents;
--   DROP TRIGGER IF EXISTS owner_agents_count_del ON owner_agents;
--   DROP TRIGGER IF EXISTS owner_agents_count_trunc ON owner_agents;
--   DROP FUNCTION IF EXISTS owner_agents_count_ins();
--   DROP FUNCTION IF EXISTS owner_agents_count_del();
--   DROP FUNCTION IF EXISTS owner_agents_count_trunc();
--   DELETE FROM owner_agents_count;
--   COMMIT;
--   SQL
-- 適用: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-12-22-owner-agents-count.sql

BEGIN;

SET LOCAL lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS owner_agents_count (
  id integer PRIMARY KEY,
  n bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT owner_agents_count_single_row CHECK (id = 1),
  CONSTRAINT owner_agents_count_nonneg CHECK (n >= 0)
);

CREATE OR REPLACE FUNCTION owner_agents_count_ins() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE owner_agents_count SET n = n + (SELECT count(*) FROM owner_agents_new_rows), updated_at = now() WHERE id = 1;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION owner_agents_count_del() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE owner_agents_count SET n = n - (SELECT count(*) FROM owner_agents_old_rows), updated_at = now() WHERE id = 1;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION owner_agents_count_trunc() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE owner_agents_count SET n = 0, updated_at = now() WHERE id = 1;
  RETURN NULL;
END
$$;

LOCK TABLE owner_agents IN SHARE ROW EXCLUSIVE MODE;

-- INSERT … ON CONFLICT DO UPDATE で既にあった行は、INSERT の遷移表に入らない（行数は変わらない）。
CREATE OR REPLACE TRIGGER owner_agents_count_ins AFTER INSERT ON owner_agents
  REFERENCING NEW TABLE AS owner_agents_new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION owner_agents_count_ins();
CREATE OR REPLACE TRIGGER owner_agents_count_del AFTER DELETE ON owner_agents
  REFERENCING OLD TABLE AS owner_agents_old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION owner_agents_count_del();
CREATE OR REPLACE TRIGGER owner_agents_count_trunc AFTER TRUNCATE ON owner_agents
  FOR EACH STATEMENT EXECUTE FUNCTION owner_agents_count_trunc();

INSERT INTO owner_agents_count (id, n, updated_at)
VALUES (1, (SELECT count(*) FROM owner_agents), now())
ON CONFLICT (id) DO UPDATE SET n = EXCLUDED.n, updated_at = EXCLUDED.updated_at;

COMMIT;
