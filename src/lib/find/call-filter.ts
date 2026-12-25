// GET /api/v1/find の call=plain_get と max_usd（find-fit サーバー）。
import type { FindListing } from "@/lib/find/reads";
import type { PayWith, PayWithRecord } from "@/lib/find/pay-with";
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

export type CallFilterParse =
  | { ok: true; value: CallFilterActive | null }
  | { ok: false; error: "invalid_call_filter"; reason: string };

export function emptyLeftOut(): LeftOutCounts {
  return { not_get: 0, input_required: 0, unknown: 0, bad_amount: 0, over_max: 0 };
}

export function maxUsdToMicros(raw: string): bigint | null {
  const v = raw.trim();
  if (!MAX_USD_RE.test(v)) return null;
  const [whole, frac = ""] = v.split(".");
  const wholeN = BigInt(whole);
  const fracPadded = `${frac}000000`.slice(0, 6);
  const micros = wholeN * 1_000_000n + BigInt(fracPadded);
  if (micros <= 0n) return null;
  return micros;
}

/** max_usd は Base USDC（小数 6 桁）だけ。 */
export function payWithSupportsPlainGetMax(pw: PayWith): boolean {
  if (pw.symbol !== "USDC") return false;
  return usdcAssetForNetwork(pw.network) !== null;
}

/** searchParams alone misses duplicate keys some stacks collapse; scan the raw query too. */
function duplicateParam(searchParams: URLSearchParams, rawQuery: string, name: string): boolean {
  if (searchParams.getAll(name).length > 1) return true;
  const re = new RegExp(`(?:^|[&?])${name}=`, "g");
  let n = 0;
  for (const _ of rawQuery.matchAll(re)) n++;
  return n > 1;
}

/**
 * call / max_usd / pay_network / pay_asset はセットで送る。
 * どれか1つだけ送ったときも 400。
 */
export function parseCallFilter(
  searchParams: URLSearchParams,
  payWith: PayWith | null,
  rawQuery = "",
): CallFilterParse {
  const hasCall = searchParams.has("call");
  const hasMax = searchParams.has("max_usd");
  if (!hasCall && !hasMax) return { ok: true, value: null };

  const quartet = hasCall || hasMax || searchParams.has("pay_network") || searchParams.has("pay_asset");
  if (!hasCall) return { ok: false, error: "invalid_call_filter", reason: "missing call" };
  if (!hasMax) return { ok: false, error: "invalid_call_filter", reason: "missing max_usd" };
  if (!payWith) {
    if (!searchParams.has("pay_network")) {
      return { ok: false, error: "invalid_call_filter", reason: "missing pay_network" };
    }
    return { ok: false, error: "invalid_call_filter", reason: "missing pay_asset" };
  }

  if (duplicateParam(searchParams, rawQuery, "call") || duplicateParam(searchParams, rawQuery, "max_usd")) {
    return { ok: false, error: "invalid_call_filter", reason: "duplicate query parameter" };
  }

  const callRaw = searchParams.get("call") ?? "";
  if (callRaw !== PLAIN_GET_CALL) {
    return { ok: false, error: "invalid_call_filter", reason: "call must be plain_get" };
  }

  const maxRaw = searchParams.get("max_usd") ?? "";
  const maxMicros = maxUsdToMicros(maxRaw);
  if (maxMicros === null) {
    return { ok: false, error: "invalid_call_filter", reason: "invalid max_usd" };
  }

  if (!payWithSupportsPlainGetMax(payWith)) {
    return { ok: false, error: "invalid_call_filter", reason: "max_usd needs USDC with 6 decimals on this chain" };
  }

  if (!quartet) {
    return { ok: false, error: "invalid_call_filter", reason: "send call, max_usd, pay_network and pay_asset together" };
  }

  return { ok: true, value: { call: PLAIN_GET_CALL, maxUsd: maxRaw.trim(), maxMicros } };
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
 * 用途に合い払える行（payablePool）の resource_key ごとに、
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