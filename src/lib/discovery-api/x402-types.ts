// Official Bazaar discovery shapes (copied for response tests).
// Source: x402-foundation/x402 typescript/packages/extensions/src/bazaar/facilitatorClient.ts
// (commit on github.com/x402-foundation/x402 main, 2026-12-31).

/** One accepted payment method on a discovered resource. */
export type PaymentRequirements = {
  scheme: string;
  network: string;
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds?: number;
  extra?: Record<string, unknown>;
};

/** A discovered x402 resource from the bazaar. */
export type DiscoveryResource = {
  resource: string;
  type: string;
  x402Version: number;
  accepts: PaymentRequirements[];
  lastUpdated: string;
  description?: string;
  metadata?: { description?: string };
  mimeType?: string;
  serviceName?: string;
  tags?: string[];
  iconUrl?: string;
  extensions?: Record<string, unknown>;
};

export type DiscoveryResourcesResponse = {
  x402Version: number;
  items: DiscoveryResource[];
  pagination: {
    limit: number;
    offset: number;
    total: number;
  };
  /** Present when responses use precomputed discovery verdicts (within freshness window). */
  verdicts_as_of?: string;
};

export type SearchDiscoveryResourcesResponse = {
  x402Version: number;
  resources: DiscoveryResource[];
  partialResults?: boolean;
  pagination?: {
    limit: number;
    cursor: string | null;
  } | null;
};

export type LastDeliveredL2Schema = "match" | "mismatch" | "no_declaration" | "not_checked";

export type Vet402DiscoveryExtension = {
  recommendation?: "ALLOW" | "WARN" | "BLOCK";
  delivered_30d?: number;
  paid_attempts_30d?: number;
  last_delivered_at?: string | null;
  /** l2_schema on the purchase counted as last delivered (same window as delivered_30d). */
  last_delivered_l2_schema?: LastDeliveredL2Schema | null;
  record_url?: string;
  /** Present only when description was filled from another row or a recent L0 402 read. */
  description_source?: "same_url_listing" | "seller_402";
};

export const DISCOVERY_X402_VERSION = 2;
