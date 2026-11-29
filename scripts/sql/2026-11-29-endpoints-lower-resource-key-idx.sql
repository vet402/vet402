-- vet402 2026-11-29 — index for host lookups on x402_endpoints (refund reader discover, seller pages).
--
-- Applied on production 2026-11-29 ~04:20 UTC (index valid, 18 MB). Safe to re-run.
-- Why: discoverSellerRefundPayTos matches lower(resource_key) = host OR LIKE 'host/%' OR LIKE 'host:%'.
-- Without an index on lower(resource_key) the planner read every settled purchase and looked up its
-- endpoint (EXPLAIN ANALYZE for x402atlas.xyz: 122.6 ms). With it: Bitmap Index Scan, 0.39 ms.
-- text_pattern_ops lets the LIKE prefix use the index under any collation.
--
-- CONCURRENTLY cannot run inside a transaction. Apply alone:
--   psql "$U" -X -v ON_ERROR_STOP=1 -f scripts/sql/2026-11-29-endpoints-lower-resource-key-idx.sql
-- Undo: DROP INDEX CONCURRENTLY IF EXISTS x402_endpoints_lower_resource_key_pattern_idx;

SET lock_timeout = '3s';
CREATE INDEX CONCURRENTLY IF NOT EXISTS x402_endpoints_lower_resource_key_pattern_idx
  ON x402_endpoints (lower(resource_key) text_pattern_ops);
