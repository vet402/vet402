// ============================================================
// 共有 payTo・価格の掲載では、公開応答から掲載単位の外部決済件数を外す。判定の内部値は変えない。
// ============================================================
import type { SellerFacts } from "./types";
import type { Others30d } from "@/lib/answer-summary/others";
import { othersOf } from "@/lib/answer-summary/others";
import type { SharedListingPayeeRead } from "./shared-listing-payee";
import { perListingSettlementReadable } from "./shared-listing-payee";

export const SHARED_LISTING_OTHERS_MESSAGE =
  "Payments from other wallets cannot be tied to this listing, because the seller lists more than one URL with the same payTo and price.";

/**
 * checkSeller の答えから要約へ、上の文を渡す印。Symbol なので JSON にも型の確認（strict）にも出ない。
 * 文字の欄にすると、checkSeller を呼ぶ口ごとに外し忘れが起きる。
 */
export const SHARED_LISTING_OTHERS_NOTE: unique symbol = Symbol("sharedListingOthersNote");

const SETTLEMENT_KEYS = [
  "settlement_30d_real",
  "settlement_30d_raw",
  "settlement_30d_test",
  "settlement_30d_measurement",
  "unique_payers_30d_real",
  "demand_shape",
] as const satisfies readonly (keyof SellerFacts)[];

/** 掲載単位の決済集計を公開 facts から落とす（wash_dominated はそのまま）。 */
export function redactSellerFactsForPublic(facts: SellerFacts): SellerFacts {
  const out = { ...facts };
  for (const k of SETTLEMENT_KEYS) {
    delete out[k];
  }
  return out;
}

export function othersForPublic(facts: unknown, shared: SharedListingPayeeRead): Others30d | null {
  if (!perListingSettlementReadable(shared)) return null;
  return othersOf(facts);
}

export function publicSellerFacts(facts: SellerFacts, shared: SharedListingPayeeRead): SellerFacts {
  return perListingSettlementReadable(shared) ? facts : redactSellerFactsForPublic(facts);
}