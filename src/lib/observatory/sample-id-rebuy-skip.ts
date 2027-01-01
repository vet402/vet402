// ============================================================
// 見本 ID のパスで前回 400/404 だった URL の自動買い直しを止める（2027-01-02）。
// 売り手依頼の購入（SELLER_RETEST_REQUESTS）には掛けない。
// ============================================================
import { SELLER_RETEST_REQUEST_SOURCE } from "./seller-retest-requests";
import { hasSampleIdPathSegment } from "./sample-id-path";

export function sampleIdRebuySkipReason(input: {
  resourceUrl: string;
  lastHttpStatusPaid: number | null | undefined;
  source?: string | null;
}): "sample_id_rebuy_skip" | null {
  if (input.source === SELLER_RETEST_REQUEST_SOURCE) return null;
  if (!hasSampleIdPathSegment(input.resourceUrl)) return null;
  const status = input.lastHttpStatusPaid;
  if (status !== 400 && status !== 404) return null;
  return "sample_id_rebuy_skip";
}

export function shouldSkipSampleIdRebuy(input: {
  resourceUrl: string;
  lastHttpStatusPaid: number | null | undefined;
  source?: string | null;
}): boolean {
  return sampleIdRebuySkipReason(input) !== null;
}
