import { round6 } from "@/lib/protect/evidence";
import { usdPercentiles } from "@/lib/price-reference/percentile";
import { microToUsd6, usd6ToMicro } from "@/lib/price-reference/ledger-usd";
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
  distinct_settled_eurc_30d: number;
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
 * delivered_rate と effective_price は USDC 換算可能な settled のみ（EURC は price_eur に分離）。
 */
export function buildBucketAggregate(body: BucketAggregateInput): Omit<PriceReferenceV1, "signature_envelope"> {
  const settledRows = body.purchases.filter((p) => isSettled(p.status));

  const usdSettledRows = settledRows.filter((p) => p.amountMicro !== null && p.amountMicro > 0n);
  const delivered = usdSettledRows.filter(isDeliveredRow).length;
  const settledUsd = usdSettledRows.length;

  const settledWithPrice = usdSettledRows.filter((p) => p.amountMicro !== null && p.amountMicro > 0n);
  const priceMicros = settledWithPrice
    .map((p) => p.amountMicro)
    .filter((m): m is bigint => m !== null && m > 0n);

  const eurcSettledWithPrice = settledRows.filter((p) => p.eurcMicro !== null && p.eurcMicro > 0n);
  const eurcMicros = eurcSettledWithPrice
    .map((p) => p.eurcMicro)
    .filter((m): m is bigint => m !== null && m > 0n);

  const usdSampleOk = body.distinct_settled_usd_30d >= 10 && priceMicros.length > 0;
  const eurcSampleOk = body.distinct_settled_eurc_30d >= 10 && eurcMicros.length > 0;

  const sufficient =
    body.listings_n >= 3 &&
    body.distinct_settled_30d >= 10 &&
    (settledRows.length === 0 || usdSampleOk || eurcSampleOk);

  const status: PriceReferenceStatus = sufficient ? "ok" : "insufficient_sample";

  let delivered_rate_30d: number | null = null;
  let price_usd = null as ReturnType<typeof usdPercentiles>;
  let price_eurc = null as ReturnType<typeof usdPercentiles>;
  let effective_price_median_usd: string | null = null;
  let delivered_per_dollar: number | null = null;

  if (status === "ok" && usdSampleOk && settledUsd > 0) {
    delivered_rate_30d = round6(delivered / settledUsd);
    price_usd = usdPercentiles(priceMicros);
    if (price_usd && delivered_rate_30d > 0) {
      const medianMicro = usd6ToMicro(price_usd.median);
      if (medianMicro !== null) {
        const effectiveMicro = BigInt(Math.ceil(Number(medianMicro) / delivered_rate_30d));
        effective_price_median_usd = microToUsd6(effectiveMicro);
        const medianUsd = Number(medianMicro) / 1_000_000;
        if (medianUsd > 0) delivered_per_dollar = round6(delivered_rate_30d / medianUsd);
      }
    }
  }

  if (status === "ok" && eurcSampleOk && eurcMicros.length > 0) {
    price_eurc = usdPercentiles(eurcMicros);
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
    price_eurc: status === "ok" ? price_eurc : null,
    delivered_rate_30d: status === "ok" ? delivered_rate_30d : null,
    effective_price_median_usd: status === "ok" ? effective_price_median_usd : null,
    delivered_per_dollar: status === "ok" ? delivered_per_dollar : null,
    protect_pass_rate_30d,
  };
}