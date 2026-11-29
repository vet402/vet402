-- Keyless daily free tier for decision routes (2026-12-01). Apply by owner on production; tests use TEST_DATABASE_URL.

CREATE TABLE IF NOT EXISTS keyless_daily_usage (
  ip_hash text NOT NULL,
  day date NOT NULL,
  count int NOT NULL,
  PRIMARY KEY (ip_hash, day)
);