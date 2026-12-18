-- x402_endpoints.on_temporary_host: POOLED_SUFFIXES 判定を取り込み時に保持（2026-12-18）。
-- drizzle schema には宣言しない（本番で SQL 適用前に drizzle が列を要求しないため）。
-- 一覧は registered-domain.ts POOLED_SUFFIXES と同じ。

ALTER TABLE x402_endpoints ADD COLUMN IF NOT EXISTS on_temporary_host boolean;

UPDATE x402_endpoints e
SET on_temporary_host = (
  lower(regexp_replace(split_part(e.resource_key, '/', 1), ':[0-9]+$', '')) = ANY (ARRAY[
    'trycloudflare.com', 'ngrok.io', 'ngrok.app', 'ngrok.dev', 'ngrok-free.app', 'ngrok-free.dev',
    'loca.lt', 'lhr.life', 'localhost.run', 'sslip.io', 'nip.io', 'duckdns.org', 'ts.net', 'serveo.net'
  ]::text[])
  OR lower(regexp_replace(split_part(e.resource_key, '/', 1), ':[0-9]+$', '')) LIKE '%.trycloudflare.com'
  OR lower(regexp_replace(split_part(e.resource_key, '/', 1), ':[0-9]+$', '')) LIKE '%.ngrok.io'
  OR lower(regexp_replace(split_part(e.resource_key, '/', 1), ':[0-9]+$', '')) LIKE '%.ngrok.app'
  OR lower(regexp_replace(split_part(e.resource_key, '/', 1), ':[0-9]+$', '')) LIKE '%.ngrok.dev'
  OR lower(regexp_replace(split_part(e.resource_key, '/', 1), ':[0-9]+$', '')) LIKE '%.ngrok-free.app'
  OR lower(regexp_replace(split_part(e.resource_key, '/', 1), ':[0-9]+$', '')) LIKE '%.ngrok-free.dev'
  OR lower(regexp_replace(split_part(e.resource_key, '/', 1), ':[0-9]+$', '')) LIKE '%.loca.lt'
  OR lower(regexp_replace(split_part(e.resource_key, '/', 1), ':[0-9]+$', '')) LIKE '%.lhr.life'
  OR lower(regexp_replace(split_part(e.resource_key, '/', 1), ':[0-9]+$', '')) LIKE '%.localhost.run'
  OR lower(regexp_replace(split_part(e.resource_key, '/', 1), ':[0-9]+$', '')) LIKE '%.sslip.io'
  OR lower(regexp_replace(split_part(e.resource_key, '/', 1), ':[0-9]+$', '')) LIKE '%.nip.io'
  OR lower(regexp_replace(split_part(e.resource_key, '/', 1), ':[0-9]+$', '')) LIKE '%.duckdns.org'
  OR lower(regexp_replace(split_part(e.resource_key, '/', 1), ':[0-9]+$', '')) LIKE '%.ts.net'
  OR lower(regexp_replace(split_part(e.resource_key, '/', 1), ':[0-9]+$', '')) LIKE '%.serveo.net'
)
WHERE on_temporary_host IS DISTINCT FROM true;

CREATE INDEX IF NOT EXISTS x402_endpoints_on_temporary_host_idx
  ON x402_endpoints (on_temporary_host)
  WHERE on_temporary_host IS TRUE;