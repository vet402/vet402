-- P2-2 get_price_reference: curated use_bucket per listing (capability_tags vocabulary).
CREATE TABLE IF NOT EXISTS x402_endpoint_capability_tags (
  endpoint_id uuid NOT NULL REFERENCES x402_endpoints(id) ON DELETE CASCADE,
  use_bucket text NOT NULL,
  created_at timestamptz DEFAULT now(),
  CONSTRAINT x402_endpoint_capability_tags_uq UNIQUE (endpoint_id, use_bucket)
);

CREATE INDEX IF NOT EXISTS x402_endpoint_capability_tags_bucket_idx
  ON x402_endpoint_capability_tags (use_bucket);