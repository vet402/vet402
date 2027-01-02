// GET /api/v1/find の call=plain_get と max_usd（find-fit サーバー）。
import type { FindListing } from "@/lib/find/reads";
import type { PayWith, PayWithReason, PayWithRecord } from "@/lib/find/pay-with";
import { usdcAssetForNetwork } from "@/lib/observatory/chains";
import { dollarDecimals } from "@/lib/find/price-usd";
import { dollarAssetsOn } from "@/lib/answer-summary/amount";
import { plainGetOf, type PlainGetVerdict } from "@/lib/find/plain-get";

export const CALL_FILTER_QUERY_KEYS = ["call", "max_usd"] as const;
export const PLAIN_GET_CALL = "plain_get";

const MAX_USD_RE = /^\d{1,6}(\.\d{1,6})?$/;

export type LeftOutCounts = {
  not_get: number;
  input_required: number;
  unknown: number;
  bad_amount: number;
  over_max: number;
};

export type CallFilterActive = {
  /** null: 値段だけで絞る（max_usd と pay_network）。 */
  call: typeof PLAIN_GET_CALL | null;
  maxUsd: string;
  /** 上限。絞る資産の最小単位（6 桁の USDC なら 100 万分の 1 ドル）。 */
  maxMicros: bigint;
  /** 無料 find: pay_network なしで max_usd だけ。掲載額と last_delivered_paid_usd で絞る。 */
  listingPriceOnly?: boolean;
};

export const CALL_FILTER_REASONS = [
  "missing_max_usd",
  "invalid_call",
  "invalid_max_usd",
  "max_usd_needs_usdc",
] as const;
export type CallFilterReason = (typeof CALL_FILTER_REASONS)[number] | PayWithReason;

export type CallFilterParse =
  | { ok: true; value: CallFilterActive | null }
  | { ok: false; error: "invalid_call_filter"; reason: CallFilterReason };

export function emptyLeftOut(): LeftOutCounts {
  return { not_get: 0, input_required: 0, unknown: 0, bad_amount: 0, over_max: 0 };
}

export function maxUsdToMicros(raw: string): bigint | null {
  if (!MAX_USD_RE.test(raw)) return null;
  const [whole, frac = ""] = raw.split(".");
  const wholeN = BigInt(whole);
  const fracPadded = `${frac}000000`.slice(0, 6);
  const micros = wholeN * 1_000_000n + BigInt(fracPadded);
  if (micros <= 0n) return null;
  return micros;
}

/** 有料の find だけ: max_usd は、その鎖の USDC（usdcAssetForNetwork の表にある 6 桁の物）だけ。記号で書いても番地で書いても同じ。 */
export function payWithSupportsMaxUsd(pw: PayWith): boolean {
  const usdc = usdcAssetForNetwork(pw.network);
  return usdc !== null && pw.assets.some((a) => a.toLowerCase() === usdc.toLowerCase());
}

/** pay_asset を省いた時の資産。その網のドル建ての資産（多くは USDC）。 */
export function defaultDollarAsset(network: string | null | undefined): string {
  const first = network ? dollarAssetsOn(network)[0] : undefined;
  return first && first.symbol !== "USDC" ? first.id : "USDC";
}

/** max_usd はドルの額なので、pay_asset を省いた時はその網のドル建ての資産と読む（call を送った時は今までどおり 4 つとも要る）。 */
export function payAssetForMaxUsd(searchParams: URLSearchParams, anyDollar = false): string | null {
  const asset = searchParams.get("pay_asset");
  if (asset !== null || !searchParams.has("max_usd") || searchParams.has("call")) return asset;
  if (!searchParams.has("pay_network")) return null;
  return anyDollar ? defaultDollarAsset(searchParams.get("pay_network")) : "USDC";
}

/**
 * max_usd と比べられるドル建ての資産の桁。読めない資産（EURC・知らない番地）と、402 の額が小数の網（XRPL）は null。
 * 6 桁と決めつけない: Stellar の USDC は 7 桁、BNB Chain の USD1 は 18 桁。
 */
export function maxUsdDecimalsOf(pw: PayWith): number | null {
  const all = pw.assets.map((a) => dollarDecimals(pw.network, a));
  const one = all[0] ?? null;
  return one !== null && all.every((d) => d === one) ? one : null;
}

/** max_usd（100 万分の 1 ドル）を、その資産の最小単位にする。 */
export function maxUnitsOf(maxMicros: bigint, decimals: number): bigint {
  return decimals >= 6 ? maxMicros * 10n ** BigInt(decimals - 6) : maxMicros / 10n ** BigInt(6 - decimals);
}

/**
 * call を送ったら、call・max_usd・pay_network・pay_asset は 4 つ一緒。欠けたら 400（SDK の払う前の選び方が、絞れていない
 * 一覧を受け取らないための決まり）。
 * 2026-12-28: max_usd だけなら pay_network と一緒で足りる。値段は、その網でその出品が求める USDC の額と比べる。網が無いと
 * どの額と比べるかが決まらないので、pay_network は要る。
 * pay は parsePayWith の答え（読めなければその理由をそのまま返す）。同じ名前の 2 回書きは rejectUnknownQuery が先に 400 にする。
 */
export function parseCallFilter(
  searchParams: URLSearchParams,
  pay: { ok: true; value: PayWith | null } | { ok: false; reason: PayWithReason },
  /** 無料の口だけ true。どの網のドル建ての資産でも受ける。有料の find が受ける物は変えない。 */
  anyDollar = false,
): CallFilterParse {
  const call = searchParams.get("call");
  const maxUsd = searchParams.get("max_usd");
  if (call === null && maxUsd === null) return { ok: true, value: null };
  const bad = (reason: CallFilterReason): CallFilterParse => ({ ok: false, error: "invalid_call_filter", reason });
  if (maxUsd === null) return bad("missing_max_usd");
  if (call !== null && call !== PLAIN_GET_CALL) return bad("invalid_call");
  const maxMicros = maxUsdToMicros(maxUsd);
  if (maxMicros === null) return bad("invalid_max_usd");
  if (call === null && pay.ok && pay.value === null) {
    if (!anyDollar) return bad("missing_pay_network");
    return { ok: true, value: { call: null, maxUsd, maxMicros, listingPriceOnly: true } };
  }
  if (!pay.ok) return bad(pay.reason);
  if (pay.value === null) return bad("missing_pay_network");
  const decimals = anyDollar ? maxUsdDecimalsOf(pay.value) : payWithSupportsMaxUsd(pay.value) ? 6 : null;
  if (decimals === null) return bad("max_usd_needs_usdc");
  return { ok: true, value: { call: call === null ? null : PLAIN_GET_CALL, maxUsd, maxMicros: maxUnitsOf(maxMicros, decimals) } };
}

export type RowCallFilterReason = PlainGetVerdict | "bad_amount" | "over_max" | "keep";

const LEFT_OUT_ORDER: RowCallFilterReason[] = [
  "not_get",
  "input_required",
  "unknown",
  "bad_amount",
  "over_max",
];

function integerAmountString(amount: string | null | undefined): boolean {
  if (amount == null || amount === "") return false;
  return /^\d+$/.test(amount);
}

export function rowCallFilterReason(
  listing: FindListing,
  record: PayWithRecord | undefined,
  schema: unknown | null | undefined,
  maxMicros: bigint,
  plainGetOnly = true,
): RowCallFilterReason {
  const pg = plainGetOnly ? plainGetOf({ method: listing.method ?? null, declaredSchema: schema ?? null }) : "yes";
  if (pg !== "yes") return pg;
  const amount = record?.accept.amount;
  if (!integerAmountString(amount)) return "bad_amount";
  if (BigInt(amount!) > maxMicros) return "over_max";
  return "keep";
}

export function rowPassesCallFilter(
  listing: FindListing,
  record: PayWithRecord | undefined,
  schema: unknown | null | undefined,
  maxMicros: bigint,
  plainGetOnly = true,
): boolean {
  return rowCallFilterReason(listing, record, schema, maxMicros, plainGetOnly) === "keep";
}

function pickLeftOutReason(reasons: RowCallFilterReason[]): RowCallFilterReason {
  for (const r of LEFT_OUT_ORDER) {
    if (reasons.includes(r)) return r;
  }
  return "unknown";
}

/**
 * fitResourceKeys（用途に合い、足切りを越えて払える掲載。pay_with.payable と同じ集合）ごとに、
 * フィルタ後に1行も残らなければ left_out に数える。
 */
export function countLeftOut(
  payablePool: readonly FindListing[],
  fitResourceKeys: ReadonlySet<string>,
  records: ReadonlyMap<string, PayWithRecord>,
  schemaFor: (observatoryId: string) => unknown | null | undefined,
  maxMicros: bigint,
  plainGetOnly = true,
): LeftOutCounts {
  const out = emptyLeftOut();
  const byKey = new Map<string, FindListing[]>();
  for (const row of payablePool) {
    const key = row.resourceKey.toLowerCase();
    if (!fitResourceKeys.has(key)) continue;
    const list = byKey.get(key);
    if (list) list.push(row);
    else byKey.set(key, [row]);
  }
  for (const rows of byKey.values()) {
    const reasons = rows.map((r) =>
      rowCallFilterReason(r, records.get(r.observatoryId), schemaFor(r.observatoryId), maxMicros, plainGetOnly),
    );
    if (reasons.some((r) => r === "keep")) continue;
    const pick = pickLeftOutReason(reasons);
    if (pick === "keep") continue;
    out[pick as keyof LeftOutCounts]++;
  }
  return out;
}

export function filterPayablePoolForCall(
  payablePool: readonly FindListing[],
  records: ReadonlyMap<string, PayWithRecord>,
  schemaFor: (observatoryId: string) => unknown | null | undefined,
  maxMicros: bigint,
  plainGetOnly = true,
): FindListing[] {
  return payablePool.filter((row) =>
    rowPassesCallFilter(row, records.get(row.observatoryId), schemaFor(row.observatoryId), maxMicros, plainGetOnly),
  );
}
