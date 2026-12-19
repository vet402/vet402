import { round6 } from "@/lib/protect/evidence";
import { medianMicro, usdPercentiles } from "@/lib/price-reference/percentile";
import { microToUsd6 } from "@/lib/price-reference/ledger-usd";
import type { PriceReferenceStatus, PriceReferenceV1, PriceReferenceInput } from "@/lib/price-reference/types";

export type PurchaseRow = {
  endpointId: string;
  status: string;
  httpStatusPaid: number | null;
  payloadNonEmpty?: boolean | null;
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

function isDeliveredRow(row: PurchaseRow): boolean {
  if (row.status !== "settled") return false;
  const code = row.httpStatusPaid;
  if (typeof code !== "number" || code < 200 || code > 299 || code === 202) return false;
  if (row.payloadNonEmpty === false) return false;
  return true;
}

/**
 * 配送実績補正（spec P2-2）:
 *   delivered_rate_30d = delivered / settled（30 日・バケット内の vet402 L1 購入）
 *   effective_price_median_usd = median(price) / delivered_rate（配送成功あたりの期待支払い）
 *   delivered_per_dollar = delivered_rate / median(price)
 *
 * delivered_rate と effective_price は USDC 換算可能な settled のみ（EURC は USD 欄に混ぜない）。
 */
export function buildBucketAggregate(body: BucketAggregateInput): Omit<PriceReferenceV1, "signature_envelope"> {
  const settledRows = body.purchases.filter((p) => isSettled(p.status));

  const usdSettledRows = settledRows.filter((p) => p.amountMicro !== null && p.amountMicro > 0n);
  const delivered = usdSettledRows.filter(isDeliveredRow).length;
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

  const usdSampleOk = body.distinct_settled_usd_30d >= 10 && priceMicros.length > 0;

  const sufficient =
    body.listings_n >= 3 && body.distinct_settled_30d >= 10 && (settledRows.length === 0 || usdSampleOk);

  const status: PriceReferenceStatus = sufficient ? "ok" : "insufficient_sample";

  let delivered_rate_30d: number | null = null;
  let price_usd = null as ReturnType<typeof usdPercentiles>;
  let effective_price_median_usd: string | null = null;
  let delivered_per_dollar: number | null = null;

  if (status === "ok" && usdSampleOk && settledUsd > 0) {
    delivered_rate_30d = round6(delivered / settledUsd);
    price_usd = usdPercentiles(priceMicros);
    if (price_usd && delivered_rate_30d > 0) {
      const signedMedian = medianMicro(priceMicros);
      if (signedMedian !== null) {
        const rateMicro = BigInt(Math.round(delivered_rate_30d * 1_000_000));
        if (rateMicro > 0n) {
          const effectiveMicro = (signedMedian * 1_000_000n + rateMicro - 1n) / rateMicro;
          effective_price_median_usd = microToUsd6(effectiveMicro);
        }
        const medianUsd = Number(microToUsd6(signedMedian));
        if (medianUsd > 0) delivered_per_dollar = round6(delivered_rate_30d / medianUsd);
      }
    }
  }

  let protect_pass_rate_30d: number | null = null;
  const protectN = body.protectPass + body.protectFail;
  if (status === "ok" && protectN >= 3 && body.protectRatePublishable === true) {
    protect_pass_rate_30d = round6(body.protectPass / protectN);
  }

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