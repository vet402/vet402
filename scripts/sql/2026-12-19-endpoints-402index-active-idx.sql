-- L1 index402 候補の CTE（index402_listing_counts）用。active な 402index 行だけを早く数える。
-- schema.ts x402_endpoints_402index_active_idx と同じ。

CREATE INDEX CONCURRENTLY IF NOT EXISTS x402_endpoints_402index_active_idx
  ON x402_endpoints (source, status)
  WHERE source = '402index' AND status = 'active';