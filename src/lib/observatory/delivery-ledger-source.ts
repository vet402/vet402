// ============================================================
// vet402-solana の公開データの台帳（data/records/<日付>/obs_*.json・署名つき x402-observation 記録）を写した
// x402_endpoints の source と、その購入行の印（2026-12-06）。
//
// 重い依存を持たない小さな定数だけのモジュール。公開の集計（l1-public-aggregate.ts）・掲載の除外
// （seller-retest-requests.ts）・取り込み（delivery-ledger-ingest.ts）が同じ値を読む。
// ============================================================

/**
 * x402_endpoints.source — カタログ同期・L0/L1 の候補・公開の掲載数の対象外（vet402_evm_lane と同型）。
 * この source の出品の購入は、公開の L1 総数（state の l1・/reliability・export.csv ほか）にも入れない。
 * 売り手ごとの判定（decide の facts・/check・記録頁・purchases API）には入れる。
 */
export const DELIVERY_LEDGER_ENDPOINT_SOURCE = "vet402_delivery_ledger";

/** raw_response_meta.lateSettlement.matchedBy（settlement-source.ts は vet402_lane_record と読む）。 */
export const DELIVERY_LEDGER_MATCHED_BY = "delivery_ledger_public_record";

/** x402_l1_purchases.settlement_verify_reason（台帳の記録が決済を示した行）。 */
export const DELIVERY_LEDGER_VERIFY_REASON = "delivery_ledger_public_record";
