export type PurchaseRow = {
  seller_request_id: string;
  attempted_at_ms: number;
  status: string;
  http_status: number | null;
  resource_url: string;
  full_body: string | null;
  full_body_reason: string | null;
  response_sha256: string | null;
  tx_hash: string | null;
};

export type AnchorsMap = Record<string, { anchored_at_ms: number; tx_hash: string }>;

export type SkippedPurchase = {
  seller_request_id: string;
  reason: string;
};

export type ObservationArchiveFile = {
  v: 1;
  station: string;
  day: string;
  start_ms: number;
  end_ms: number;
  fetched_at_ms: number;
  complete: boolean;
  pages: readonly string[];
  pages_sha256: readonly string[];
};