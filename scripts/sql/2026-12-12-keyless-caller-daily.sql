-- 鍵なしの check・decision・resource decision・MCP の 200 を、UTC 日×呼び手で数える（2026-12-12）。
-- 呼び手は sha256(その日の塩 + IP)。IP も UA も列にしない。塩は UTC 日が変わると消す。
-- 週の口が分布を出すまで、記録を始めてから丸い月曜週が 7 日たつ必要がある。
-- 回数の行は 90 日より古いものを purge-logs が消す。塩は前日以前を消す。本番へはオーナーがこのファイルを流す。値段・payTo・network は変えない。

CREATE TABLE IF NOT EXISTS keyless_decision_day_salts (
  day date PRIMARY KEY,
  salt text NOT NULL
);

CREATE TABLE IF NOT EXISTS keyless_decision_caller_days (
  day date NOT NULL,
  caller_hash text NOT NULL,
  calls int NOT NULL,
  PRIMARY KEY (day, caller_hash)
);
