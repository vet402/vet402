// ============================================================
// Full-host cache metadata for Data Cache trimming (loaded lazily from cached.ts to avoid import cycles).
// 入口: buildSellerDetailCacheViewWithReputation。
// ============================================================
import type { SellerDetail, SellerDetailCacheView } from "./board";
import { buildSellerDetailCacheViewBase } from "./detail-cache";
import { deliveredListings, latestDeliveredRecordId, reputationHostEvidence } from "./reputation-evidence";

/** Full-host cache metadata for Data Cache trimming (loaded lazily from cached.ts to avoid import cycles). */
export function buildSellerDetailCacheViewWithReputation(full: SellerDetail): SellerDetailCacheView {
  const base = buildSellerDetailCacheViewBase(full);
  const delivered = deliveredListings(full);
  if (delivered.length === 0) return base;
  return {
    ...base,
    reputation: {
      hostEvidence: reputationHostEvidence(full),
      deliveredListings: delivered,
      latestRecordId: latestDeliveredRecordId(full),
    },
  };
}