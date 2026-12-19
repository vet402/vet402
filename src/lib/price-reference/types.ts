import type { CapabilityTag } from "@/lib/discovery/capability-tags";

export type PriceReferenceStatus = "ok" | "insufficient_sample";

export type PriceUsdBand = {
  p25: string;
  median: string;
  p75: string;
};

export type SignatureEnvelopeUnsigned = {
  algorithm: "Ed25519";
  canonicalization: "RFC8785-JCS";
  key_id: string;
  issued_at: string;
  expires_at: string;
};

export type SignatureEnvelope = SignatureEnvelopeUnsigned & {
  signature: string;
};

export type PriceReferenceInput = {
  use_bucket: CapabilityTag;
  network: string | null;
};

export type PriceReferenceV1 = {
  type: "price_reference.v1";
  input: PriceReferenceInput;
  status: PriceReferenceStatus;
  listings_n: number;
  distinct_settled_30d: number;
  price_usd: PriceUsdBand | null;
  /** EURC ledger units at 6 decimal places (EUR, not USD). Null when no EURC-priced settled rows. */
  price_eurc: PriceUsdBand | null;
  delivered_rate_30d: number | null;
  effective_price_median_usd: string | null;
  delivered_per_dollar: number | null;
  protect_pass_rate_30d: number | null;
  signature_envelope: SignatureEnvelope;
};