import { completeBodyOf } from "@/lib/observatory/answer-check/body";
import { storedAnswerFromPurchaseRow } from "@/lib/observatory/answer-check/purchase-row";
import type { StoredAnswer } from "@/lib/observatory/answer-check/types";
import { classifyL3Field } from "./classify";
import {
  diffOf,
  numbersMatch,
  parseNumericValue,
  withinBaseGasTolerance,
  withinRelativeTolerance,
} from "./compare";
import {
  baseBalanceAtBlock,
  baseGasMedianGwei,
  coinbaseClose,
  ecbFxRate,
  krakenClose,
  medianOf,
  skewSeconds,
} from "./sources";
import type {
  L3CheckInput,
  L3CorrectnessResult,
  L3FetchFn,
  L3ResultKind,
  L3Tolerance,
} from "./types";
import {
  L3_CORRECTNESS_PAYLOAD_VERSION,
  L3_CRYPTO_PRICE_REL_TOLERANCE,
  L3_FX_RATE_REL_TOLERANCE,
  L3_TIME_SKEW_SECONDS,
} from "./types";

function notChecked(reason: string, field: L3CorrectnessResult["field"] = null): L3CorrectnessResult {
  return {
    version: L3_CORRECTNESS_PAYLOAD_VERSION,
    checkedAt: new Date().toISOString(),
    field,
    result: "not_checked",
    reason,
    observed: null,
    reference: null,
    diff: null,
    tolerance: null,
  };
}

function bodyJsonOf(input: L3CheckInput): Record<string, unknown> | null {
  if (input.bodyIncomplete === true) return null;
  if (input.contentType && !input.contentType.toLowerCase().includes("json")) {
    const t = input.bodyText?.trim() ?? "";
    if (t.startsWith("{")) {
      // allow json without content-type when shape is obvious
    } else return null;
  }
  const text = input.bodyText;
  if (!text) return null;
  try {
    const p = JSON.parse(text);
    if (typeof p !== "object" || p === null || Array.isArray(p)) return null;
    return p as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * 分野ごとに、単位が決まるキーだけを読む。単位が決まらない値（value・wei か ETH か分からない balance 等）は
 * 読まない（not_checked）。単位の取り違えで正しい答えを off にしないため。
 */
const OBSERVED_KEYS: Record<NonNullable<L3CorrectnessResult["field"]>, { key: string; unit: string }[]> = {
  crypto_price: ["price", "usd", "last", "spot", "price_usd", "usd_price"].map((key) => ({ key, unit: "usd" })),
  fx_rate: ["rate", "fx_rate", "exchange_rate"].map((key) => ({ key, unit: "ratio" })),
  base_gas: ["gwei", "base_fee_gwei", "basefee_gwei", "gas_price_gwei", "gasPriceGwei", "baseFeeGwei"].map((key) => ({
    key,
    unit: "gwei",
  })),
  base_balance: [
    { key: "balance_eth", unit: "eth" },
    { key: "eth", unit: "eth" },
    { key: "balance_wei", unit: "wei" },
    { key: "wei", unit: "wei" },
  ],
};

function observedFor(
  field: NonNullable<L3CorrectnessResult["field"]>,
  body: Record<string, unknown>,
): { value: number; text: string; unit: string } | null {
  for (const { key, unit } of OBSERVED_KEYS[field]) {
    const n = parseNumericValue(body[key]);
    if (n) return unit === "wei" ? { value: n.value / 1e18, text: String(n.value / 1e18), unit: "eth" } : { ...n, unit };
  }
  return null;
}

function verdict(
  observed: { value: number; unit: string },
  at: string,
  reference: { median: number; sources: import("./types").L3SourceReading[] },
  tolerance: L3Tolerance,
  match: boolean,
  field: NonNullable<L3CorrectnessResult["field"]>,
): L3CorrectnessResult {
  const result: L3ResultKind = match ? "correct" : "off";
  return {
    version: L3_CORRECTNESS_PAYLOAD_VERSION,
    checkedAt: new Date().toISOString(),
    field,
    result,
    reason: match ? "within_tolerance" : "outside_tolerance",
    observed: { value: observed.value, unit: observed.unit, at },
    reference,
    diff: diffOf(observed.value, reference.median),
    tolerance,
  };
}

function referenceSkewOk(attemptedAt: string, sources: { at: string }[]): boolean {
  for (const s of sources) {
    if (skewSeconds(attemptedAt, s.at) > L3_TIME_SKEW_SECONDS) return false;
  }
  return true;
}

export async function checkL3Correctness(input: L3CheckInput, fetchFn: L3FetchFn): Promise<L3CorrectnessResult> {
  if (input.bodyIncomplete === true) {
    const field =
      classifyL3Field({
        description: input.description,
        resourceUrl: input.resourceUrl,
        bodyText: input.bodyText,
        requestText: input.requestText,
      })?.field ?? null;
    return notChecked("body_incomplete", field);
  }

  const classified = classifyL3Field({
    description: input.description,
    resourceUrl: input.resourceUrl,
    bodyText: input.bodyText,
    requestText: input.requestText,
  });
  if (!classified) return notChecked("unclassified");

  const body = bodyJsonOf(input);
  if (!body) return notChecked("body_not_json", classified.field);

  const observedRaw = observedFor(classified.field, body);
  if (!observedRaw) return notChecked("value_unreadable", classified.field);

  const attemptedAt = input.attemptedAt;
  const observed = { value: observedRaw.value, unit: observedRaw.unit, at: attemptedAt };

  if (classified.field === "crypto_price") {
    const sym = classified.symbol!;
    const [cb, kr] = await Promise.all([
      coinbaseClose(sym, attemptedAt, fetchFn),
      krakenClose(sym, attemptedAt, fetchFn),
    ]);
    if (!cb || !kr) return notChecked("sources_unavailable", "crypto_price");
    if (!referenceSkewOk(attemptedAt, [cb, kr])) return notChecked("time_skew", "crypto_price");
    const median = medianOf([cb.value, kr.value]);
    if (median === null) return notChecked("sources_unavailable", "crypto_price");
    const tolerance: L3Tolerance = { kind: "relative", value: L3_CRYPTO_PRICE_REL_TOLERANCE };
    const match = withinRelativeTolerance(observed.value, median, L3_CRYPTO_PRICE_REL_TOLERANCE);
    return verdict(
      observed,
      attemptedAt,
      { median, sources: [cb, kr] },
      tolerance,
      match,
      "crypto_price",
    );
  }

  if (classified.field === "fx_rate") {
    const base = classified.base!;
    const quote = classified.quote!;
    const ecb = await ecbFxRate(base, quote, attemptedAt, fetchFn);
    if (!ecb) return notChecked("sources_unavailable", "fx_rate");
    const tolerance: L3Tolerance = { kind: "relative", value: L3_FX_RATE_REL_TOLERANCE };
    const match = withinRelativeTolerance(observed.value, ecb.value, L3_FX_RATE_REL_TOLERANCE);
    return verdict(
      observed,
      attemptedAt,
      { median: ecb.value, sources: [ecb] },
      tolerance,
      match,
      "fx_rate",
    );
  }

  if (classified.field === "base_gas") {
    const ref = await baseGasMedianGwei(attemptedAt, fetchFn);
    if (!ref) return notChecked("sources_unavailable", "base_gas");
    if (!referenceSkewOk(attemptedAt, ref.sources)) return notChecked("time_skew", "base_gas");
    const tolerance: L3Tolerance = { kind: "base_gas", absGwei: 0.01, rel: 0.25 };
    const match = withinBaseGasTolerance(observed.value, ref.median);
    return verdict(observed, attemptedAt, ref, tolerance, match, "base_gas");
  }

  if (classified.field === "base_balance") {
    const addr = classified.address!;
    const ref = await baseBalanceAtBlock(addr, attemptedAt, fetchFn);
    if (!ref) return notChecked("rpc_historical_unavailable", "base_balance");
    if (!referenceSkewOk(attemptedAt, [ref])) return notChecked("time_skew", "base_balance");
    const tolerance: L3Tolerance = { kind: "exact" };
    const match = numbersMatch(ref.value, observed.value, observedRaw.text);
    return verdict(
      observed,
      attemptedAt,
      { median: ref.value, sources: [ref] },
      tolerance,
      match,
      "base_balance",
    );
  }

  return notChecked("unclassified");
}

/** True when `off` appears on at least two distinct UTC days (WARN helper, not wired to decision). */
export function l3OffOnTwoDays(results: readonly { result: string; checkedAt: string }[]): boolean {
  const days = new Set<string>();
  for (const r of results) {
    if (r.result !== "off") continue;
    days.add(r.checkedAt.slice(0, 10));
    if (days.size >= 2) return true;
  }
  return false;
}

export function l3CheckInputFromStored(
  row: StoredAnswer,
  description: string | null,
): L3CheckInput {
  const bodyText = completeBodyOf(row) ?? (row.bodyIncomplete === true ? null : row.bodyHead);
  return {
    attemptedAt: row.attemptedAt,
    description,
    resourceUrl: row.resourceUrl,
    bodyText,
    bodyIncomplete: row.bodyIncomplete,
    requestText: null,
    contentType: row.contentType,
  };
}

export type PurchaseRowForL3 = Parameters<typeof storedAnswerFromPurchaseRow>[0] & {
  description?: string | null;
};

export async function checkL3FromPurchaseRow(
  input: PurchaseRowForL3,
  fetchFn: L3FetchFn,
): Promise<L3CorrectnessResult> {
  const stored = storedAnswerFromPurchaseRow(input);
  const checkInput = l3CheckInputFromStored(stored, input.description ?? null);
  return checkL3Correctness(checkInput, fetchFn);
}