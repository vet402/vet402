import { ACCEPTED_NOT_DONE_HTTP, isDelivered, isInconclusive, isUnwatchedPaidAnswer } from "@/lib/observatory/delivery";
import { round6 } from "@/lib/protect/evidence";
import { medianMicro, usdPercentiles } from "@/lib/price-reference/percentile";
import { microToUsd6 } from "@/lib/price-reference/ledger-usd";
import type { PriceReferenceStatus, PriceReferenceV1, PriceReferenceInput } from "@/lib/price-reference/types";

/** k-anonymity and USD sample floors for price_reference.v1. Public docs read these values. */
export const PRICE_REFERENCE_MIN_LISTINGS_N = 3;
export const PRICE_REFERENCE_MIN_DISTINCT_SETTLED_30D = 10;
export const PRICE_REFERENCE_MIN_DISTINCT_SETTLED_USD_30D = 10;
export const PRICE_REFERENCE_MIN_USD_READABLE_LISTINGS = 1;

export type PurchaseRow = {
  endpointId: string;
  status: string;
  httpStatusPaid: number | null;
  payloadNonEmpty?: boolean | null;
  /** 202 の後に結果を取りに行き、届いたと確かめた（delivery.ts asyncResultDeliveredPredicate）。 */
  asyncResultDelivered?: boolean | null;
  amountMicro: bigint | null;
  eurcMicro: bigint | null;
};

export type BucketAggregateInput = {
  input: PriceReferenceInput;
  listings_n: number;
  distinct_settled_30d: number;
  distinct_settled_usd_30d: number;
  purchases: readonly PurchaseRow[];
  protectPass: number;
  protectFail: number;
  /** Set when payer independence and affiliated lists satisfy protect_evidence rules. */
  protectRatePublishable?: boolean;
};

function isSettled(status: string): boolean {
  return status === "settled";
}

/** Half-up to the nearest micro. §4.2 names no rounding rule, so this matches price_usd and round6. */
function divRoundHalfUp(numer: bigint, denom: bigint): bigint {
  const q = numer / denom;
  const r = numer % denom;
  return r * 2n >= denom ? q + 1n : q;
}

/**
 * Settled USD row where delivery can be judged, with the ledger rules of observatory/delivery.ts:
 * a 202 whose result vet402 has not seen and a held row (paid 4xx) stay out of the rate.
 * A row without a payload_non_empty record stays out too, unless a later fetch confirmed the result.
 */
function isDeliveryJudgeableRow(row: PurchaseRow): boolean {
  if (row.amountMicro === null || row.amountMicro <= 0n) return false;
  if (!isSettled(row.status)) return false;
  if (row.httpStatusPaid === ACCEPTED_NOT_DONE_HTTP) return isDelivered(row);
  if (isUnwatchedPaidAnswer(row.httpStatusPaid)) return false;
  if (isInconclusive({ status: row.status, httpStatusPaid: row.httpStatusPaid, txHash: null, attemptedAt: null, network: null })) return false;
  return row.payloadNonEmpty != null;
}

/**
 * 配送実績補正（spec P2-2）:
 *   delivered_rate_30d = delivered / judgeable（判定できる settled USD のみ。payload_non_empty 未記録・結果を見ていない 202・保留の 4xx は除外）
 *   effective_price_median_usd = median(price) / delivered_rate（配送成功あたりの期待支払い）
 *   delivered_per_dollar = delivered_rate / median(price)
 *
 * delivered_rate と effective_price は USDC 換算可能な settled のみ（EURC は USD 欄に混ぜない）。
 */
export function buildBucketAggregate(body: BucketAggregateInput): Omit<PriceReferenceV1, "signature_envelope"> {
  const settledRows = body.purchases.filter((p) => isSettled(p.status));

  const usdSettledRows = settledRows.filter((p) => p.amountMicro !== null && p.amountMicro > 0n);
  const judgeableUsdRows = usdSettledRows.filter(isDeliveryJudgeableRow);
  const delivered = judgeableUsdRows.filter((row) => isDelivered(row)).length;
  const judgeableUsd = judgeableUsdRows.length;
  const settledUsd = usdSettledRows.length;

  const amountsByListing = new Map<string, bigint[]>();
  for (const row of usdSettledRows) {
    if (row.amountMicro === null || row.amountMicro <= 0n) continue;
    const list = amountsByListing.get(row.endpointId) ?? [];
    list.push(row.amountMicro);
    amountsByListing.set(row.endpointId, list);
  }
  const priceMicros: bigint[] = [];
  for (const amounts of amountsByListing.values()) {
    const listingMedian = medianMicro(amounts);
    if (listingMedian !== null && listingMedian > 0n) priceMicros.push(listingMedian);
  }

  const usdSampleOk =
    body.distinct_settled_usd_30d >= PRICE_REFERENCE_MIN_DISTINCT_SETTLED_USD_30D &&
    priceMicros.length >= PRICE_REFERENCE_MIN_USD_READABLE_LISTINGS;

  const sufficient =
    body.listings_n >= PRICE_REFERENCE_MIN_LISTINGS_N &&
    body.distinct_settled_30d >= PRICE_REFERENCE_MIN_DISTINCT_SETTLED_30D &&
    (settledRows.length === 0 || usdSampleOk);

  const status: PriceReferenceStatus = sufficient ? "ok" : "insufficient_sample";

  let delivered_rate_30d: number | null = null;
  let price_usd = null as ReturnType<typeof usdPercentiles>;
  let effective_price_median_usd: string | null = null;
  let delivered_per_dollar: number | null = null;

  if (status === "ok" && usdSampleOk && settledUsd > 0) {
    price_usd = usdPercentiles(priceMicros);
    if (judgeableUsd >= PRICE_REFERENCE_MIN_DISTINCT_SETTLED_USD_30D) {
      delivered_rate_30d = round6(delivered / judgeableUsd);
    }
    if (price_usd && delivered_rate_30d != null && delivered_rate_30d > 0) {
      const signedMedian = medianMicro(priceMicros);
      if (signedMedian !== null) {
        const rateMicro = BigInt(Math.round(delivered_rate_30d * 1_000_000));
        if (rateMicro > 0n) {
          const effectiveMicro = divRoundHalfUp(signedMedian * 1_000_000n, rateMicro);
          effective_price_median_usd = microToUsd6(effectiveMicro);
        }
        const medianUsd = Number(microToUsd6(signedMedian));
        if (medianUsd > 0) delivered_per_dollar = round6(delivered_rate_30d / medianUsd);
      }
    }
  }

  // SPEC_GAP: spec v2.2 §4.2 L662 requires the field and L700 allows null,
  // but names no reason field (additionalProperties: false). v1 does not
  // compute the rate (not_computed_in_v1) until Protect rows carry use_bucket.
  const protect_pass_rate_30d: number | null = null;

  return {
    type: "price_reference.v1",
    input: body.input,
    status,
    listings_n: body.listings_n,
    distinct_settled_30d: body.distinct_settled_30d,
    price_usd: status === "ok" ? price_usd : null,
    delivered_rate_30d: status === "ok" ? delivered_rate_30d : null,
    effective_price_median_usd: status === "ok" ? effective_price_median_usd : null,
    delivered_per_dollar: status === "ok" ? delivered_per_dollar : null,
    protect_pass_rate_30d,
  };
}