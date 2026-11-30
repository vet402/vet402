/** L3 answer correctness does not feed payer recommendation or public score (this release). */
export const L3_AFFECTS_RECOMMENDATION = false as const;

/** Max seconds between purchase attempted_at and reference observation time. */
export const L3_TIME_SKEW_SECONDS = 120;

export const L3_FETCH_TIMEOUT_MS = 5_000;

export const L3_CORRECTNESS_PAYLOAD_VERSION = 1;

export type L3Field = "crypto_price" | "fx_rate" | "base_gas" | "base_balance";

export type L3ResultKind = "correct" | "off" | "not_checked";

export type L3SourceReading = {
  name: string;
  url: string;
  value: number;
  at: string;
};

export type L3Tolerance =
  | { kind: "relative"; value: number }
  | { kind: "absolute"; value: number; unit: string }
  | { kind: "base_gas"; absGwei: number; rel: number }
  | { kind: "exact" };

export const L3_CRYPTO_PRICE_REL_TOLERANCE = 0.01;
export const L3_FX_RATE_REL_TOLERANCE = 0.01;
export const L3_BASE_GAS_ABS_GWEI = 0.01;
export const L3_BASE_GAS_REL_TOLERANCE = 0.25;

export type L3CorrectnessResult = {
  version: typeof L3_CORRECTNESS_PAYLOAD_VERSION;
  checkedAt: string;
  field: L3Field | null;
  result: L3ResultKind;
  reason: string;
  observed: { value: number; unit: string; at: string } | null;
  reference: {
    median: number;
    sources: L3SourceReading[];
  } | null;
  diff: { abs: number; rel: number } | null;
  tolerance: L3Tolerance | null;
};

export type L3ClassifyInput = {
  description: string | null;
  resourceUrl: string | null;
  bodyText: string | null;
  requestText: string | null;
};

export type L3Classified = {
  field: L3Field;
  symbol?: string;
  base?: string;
  quote?: string;
  address?: string;
};

export type L3FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export type L3CheckInput = {
  attemptedAt: string;
  description: string | null;
  resourceUrl: string | null;
  bodyText: string | null;
  bodyIncomplete: boolean | null;
  requestText: string | null;
  contentType: string | null;
};