// ============================================================
// 評判頁が読む、届いた出品と証拠の年齢（純粋関数）。
// 入口: deliveredListings、reputationHostEvidence、latestDeliveredRecordId。呼び手: sellers/reputation.ts、seller-detail-cache-view.ts。
// 注意: cached.ts を import しない（reputation → cached → detail view の循環を切るため）。
// ============================================================
import { isDelivered } from "@/lib/observatory/delivery";
import { L1_FRESH_DAYS, L1_WINDOW_DAYS, type L1Basis } from "@/lib/decision/rules";
import { evidenceAgeOf, type EvidenceAge } from "@/lib/decision/reason-explain";

import type { SellerDetail, SellerListing } from "./board";

const DAY_MS = 86_400_000;

export function daysSinceDelivery(iso: string, asOfIso: string): number | null {
  const end = new Date(asOfIso).getTime();
  const start = new Date(iso).getTime();
  if (!Number.isFinite(end) || !Number.isFinite(start)) return null;
  return Math.max(0, Math.round(((end - start) / DAY_MS) * 10) / 10);
}

export function listingDeliveryStale(daysSince: number | null): boolean {
  return daysSince !== null && daysSince > L1_FRESH_DAYS;
}

export type ReputationListingAge = {
  endpointId: string;
  attemptedAt: string;
  daysSince: number | null;
  stale: boolean;
};

export function reputationListingAges(detail: SellerDetail): ReputationListingAge[] {
  const asOf = detail.fetchedAt;
  return deliveredListings(detail).map((l) => {
    const row = newestDeliveredPurchase(l);
    const attemptedAt = row?.attemptedAt ?? l.latest!.facts.attemptedAt;
    const daysSince = daysSinceDelivery(attemptedAt, asOf);
    return {
      endpointId: l.endpointId,
      attemptedAt,
      daysSince,
      stale: listingDeliveryStale(daysSince),
    };
  });
}

/** Host-level evidence_age using the same rules as /api/v1/check (newest delivered listing). */
export function reputationHostEvidence(detail: SellerDetail): EvidenceAge & { allListingsStale: boolean } {
  if (detail.cacheView?.reputation) return detail.cacheView.reputation.hostEvidence;
  const ages = reputationListingAges(detail);
  const allListingsStale = ages.length > 0 && ages.every((a) => a.stale);
  let newest: { at: string; days: number | null } | null = null;
  for (const a of ages) {
    if (!newest || a.attemptedAt > newest.at) newest = { at: a.attemptedAt, days: a.daysSince };
  }
  const staleDelivery = newest !== null && listingDeliveryStale(newest.days);
  const reason_codes = staleDelivery
    ? (["l0_pass", "l1_delivered", "l1_stale", "l2_undeclared"] as const)
    : (["l0_pass", "l1_delivered", "l2_undeclared"] as const);
  const basis: L1Basis = {
    window_days: L1_WINDOW_DAYS,
    fresh_days: L1_FRESH_DAYS,
    n_counted: ages.length,
    n_not_counted: 0,
    n_paid_undelivered: 0,
    n_paid_undelivered_since_last_delivery: 0,
    n_paid_undelivered_seller_side_since_last_delivery: 0,
    latest_counted_delivered: true,
    last_attempt_at: newest?.at ?? null,
    last_signed_attempt_at: newest?.at ?? null,
    last_delivered_at: newest?.at ?? null,
    days_since_last_attempt: newest?.days ?? null,
    days_since_last_delivery: newest?.days ?? null,
  };
  return { ...evidenceAgeOf(basis, { reason_codes: [...reason_codes] }), allListingsStale };
}

/** vet402 が Base で購入を試した出品（latest がある行）。未購入は含めない。 */
export function purchasedListings(detail: SellerDetail): SellerListing[] {
  return detail.listings.filter((l) => l.latest !== null);
}

export function deliveredListings(detail: SellerDetail): SellerListing[] {
  if (detail.cacheView?.reputation) return detail.cacheView.reputation.deliveredListings;
  return purchasedListings(detail).filter((l) => l.latest?.bucket === "delivered");
}

/** 評判表: その出品の全チェーンのうち、いちばん新しい届いた購入。 */
export function newestDeliveredPurchase(
  l: SellerListing,
): { attemptedAt: string; network: string | null } | null {
  const candidates: { attemptedAt: string; network: string | null }[] = [];
  if (l.latest?.bucket === "delivered") {
    candidates.push({ attemptedAt: l.latest.facts.attemptedAt, network: l.latest.facts.network });
  }
  const other = l.otherChain;
  if (other && isDelivered(other)) {
    candidates.push({ attemptedAt: other.attemptedAt, network: other.network });
  }
  if (candidates.length === 0) return null;
  candidates.sort(
    (a, b) =>
      b.attemptedAt.localeCompare(a.attemptedAt) || String(a.network ?? "").localeCompare(String(b.network ?? "")),
  );
  return candidates[0]!;
}

/** 評判頁の通知リンク先: 全出品のうち、いちばん新しい届いた購入の記録 endpoint id。 */
export function latestDeliveredRecordId(detail: SellerDetail): string | null {
  if (detail.cacheView?.reputation) return detail.cacheView.reputation.latestRecordId;
  let best: { attemptedAt: string; endpointId: string } | null = null;
  for (const l of deliveredListings(detail)) {
    const row = newestDeliveredPurchase(l);
    if (!row) continue;
    if (!best || row.attemptedAt > best.attemptedAt) {
      best = { attemptedAt: row.attemptedAt, endpointId: l.endpointId };
    }
  }
  return best?.endpointId ?? null;
}
