import type { FindListing } from "@/lib/find/reads";
import { findJudgedAttempts, wilsonLower, type ProtectFindRanking } from "@/lib/find/rank";
import { aggregateProtectEvidence, type ProtectOutcomeRow } from "@/lib/protect/evidence";
import type { AffiliatedListsState } from "@/lib/protect/affiliated-lists";
import { protectRankingBlendEnabled } from "@/lib/protect/config";
import { affiliatedListsForRequest } from "@/lib/protect/request-evidence";
import {
  protectSupportedFromListingRegistration,
  resolveFindListingRegistration,
} from "@/lib/protect/seller-registration";
import type { RegistryLoadResult } from "@/lib/protect/registry-snapshot";
import type { Db } from "@/lib/find/reads";
import { protectResourceKeyFromCanonicalUrl } from "@/lib/protect/origin-key";
import {
  loadPayerResolutionsForRows,
  loadProtectOutcomesForResourceKeys,
} from "@/lib/protect/outcomes-read";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export type FindProtectRankMeta = {
  protect_supported: boolean;
  protect_adjusted_lower_bound: number;
};

export function vet402WilsonForListing(s: FindListing): number {
  return wilsonLower(s.delivered30d, findJudgedAttempts(s));
}

/** Rank with the same protect_adjusted_lower_bound values that find displays. */
export function protectFindRankingFromMeta(
  meta: ReadonlyMap<string, FindProtectRankMeta>,
): ProtectFindRanking {
  return {
    enabled: true,
    lowerBoundFor: (listing) =>
      meta.get(listing.resourceKey.toLowerCase())?.protect_adjusted_lower_bound ??
      vet402WilsonForListing(listing),
    protectSupportedFor: (listing) =>
      meta.get(listing.resourceKey.toLowerCase())?.protect_supported ?? false,
  };
}

export async function buildFindProtectRankMeta(
  db: Db | null,
  listings: readonly FindListing[],
  registry: RegistryLoadResult,
): Promise<Map<string, FindProtectRankMeta>> {
  const out = new Map<string, FindProtectRankMeta>();
  const resourceByListingKey = new Map<string, string>();

  for (const s of listings) {
    if (protectSupportedFromListingRegistration(resolveFindListingRegistration(registry, s))) {
      const resourceKey = protectResourceKeyFromCanonicalUrl(s.url);
      if (resourceKey) resourceByListingKey.set(s.resourceKey.toLowerCase(), resourceKey);
    }
  }

  let byResource = new Map<string, ProtectOutcomeRow[]>();
  let payerByUnitKey = new Map<string, import("@/lib/protect/evidence").PayerResolution>();
  let affiliatedLists: AffiliatedListsState | null = null;
  const blendRanking = protectRankingBlendEnabled();
  if (blendRanking && db && resourceByListingKey.size > 0) {
    try {
      byResource = await loadProtectOutcomesForResourceKeys(db, [...new Set(resourceByListingKey.values())]);
      const allRows = [...byResource.values()].flat();
      payerByUnitKey = await loadPayerResolutionsForRows(db, allRows);
      affiliatedLists = await affiliatedListsForRequest();
    } catch (error) {
      logServerErrorSafe("find_protect_outcomes", error);
    }
  }

  const observedAt = new Date();
  for (const s of listings) {
    const vet402Wilson = vet402WilsonForListing(s);
    const supported = protectSupportedFromListingRegistration(resolveFindListingRegistration(registry, s));
    let adjusted = vet402Wilson;
    const resourceKey = resourceByListingKey.get(s.resourceKey.toLowerCase());
    if (supported && resourceKey && affiliatedLists) {
      const rows = byResource.get(resourceKey.toLowerCase()) ?? [];
      const ev = aggregateProtectEvidence({
        rows,
        payerByUnitKey,
        observedAt,
        vet402WilsonLb: vet402Wilson,
        vet402Settled30d: findJudgedAttempts(s),
        affiliatedLists,
      });
      adjusted = ev.protect_adjusted_lower_bound ?? vet402Wilson;
    }
    out.set(s.resourceKey.toLowerCase(), { protect_supported: supported, protect_adjusted_lower_bound: adjusted });
  }
  return out;
}