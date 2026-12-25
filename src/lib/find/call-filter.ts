// GET /api/v1/find の call=plain_get と max_usd（find-fit サーバー）。
import type { FindListing } from "@/lib/find/reads";
import type { PayWith, PayWithReason, PayWithRecord } from "@/lib/find/pay-with";
import { usdcAssetForNetwork } from "@/lib/observatory/chains";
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
  call: typeof PLAIN_GET_CALL;
  maxUsd: string;
  maxMicros: bigint;
};

export const CALL_FILTER_REASONS = [
  "missing_call",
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

/** max_usd は、その鎖の USDC（usdcAssetForNetwork の表にある 6 桁の物）だけ。記号で書いても番地で書いても同じ。 */
export function payWithSupportsMaxUsd(pw: PayWith): boolean {
  const usdc = usdcAssetForNetwork(pw.network);
  return usdc !== null && pw.assets.some((a) => a.toLowerCase() === usdc.toLowerCase());
}

/**
 * call・max_usd・pay_network・pay_asset は 4 つ一緒に送る。欠けたら 400。
 * pay は parsePayWith の答え（読めなければその理由をそのまま返す）。同じ名前の 2 回書きは rejectUnknownQuery が先に 400 にする。
 */
export function parseCallFilter(
  searchParams: URLSearchParams,
  pay: { ok: true; value: PayWith | null } | { ok: false; reason: PayWithReason },
): CallFilterParse {
  const call = searchParams.get("call");
  const maxUsd = searchParams.get("max_usd");
  if (call === null && maxUsd === null) return { ok: true, value: null };
  const bad = (reason: CallFilterReason): CallFilterParse => ({ ok: false, error: "invalid_call_filter", reason });
  if (call === null) return bad("missing_call");
  if (maxUsd === null) return bad("missing_max_usd");
  if (!pay.ok) return bad(pay.reason);
  if (pay.value === null) return bad("missing_pay_network");
  if (call !== PLAIN_GET_CALL) return bad("invalid_call");
  const maxMicros = maxUsdToMicros(maxUsd);
  if (maxMicros === null) return bad("invalid_max_usd");
  if (!payWithSupportsMaxUsd(pay.value)) return bad("max_usd_needs_usdc");
  return { ok: true, value: { call: PLAIN_GET_CALL, maxUsd, maxMicros } };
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
): RowCallFilterReason {
  const pg = plainGetOf({ method: listing.method ?? null, declaredSchema: schema ?? null });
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
): boolean {
  return rowCallFilterReason(listing, record, schema, maxMicros) === "keep";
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
      rowCallFilterReason(r, records.get(r.observatoryId), schemaFor(r.observatoryId), maxMicros),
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
): FindListing[] {
  return payablePool.filter((row) =>
    rowPassesCallFilter(row, records.get(row.observatoryId), schemaFor(row.observatoryId), maxMicros),
  );
}
