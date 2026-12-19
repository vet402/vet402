import type { CapabilityTag } from "@/lib/discovery/capability-tags";
import { buildBucketAggregate, type BucketAggregateInput, type PurchaseRow } from "@/lib/price-reference/aggregate";
import {
  endpointsForPriceCohort,
  listingExistedInWindow,
  networkMatches,
  originOf,
  originsExclusiveToUseBucket,
  type BucketEndpoint,
} from "@/lib/price-reference/bucket-membership";
import { ledgerUnitsToEur6, ledgerUnitsToUsd6, usd6ToMicro } from "@/lib/price-reference/ledger-usd";
import {
  filterProtectOutcomesForPriceReference,
  protectStatsForPriceReference,
} from "@/lib/price-reference/protect-bucket";
import type { AffiliatedListsState } from "@/lib/protect/affiliated-lists";
import type { ProtectOutcomeRow } from "@/lib/protect/evidence";
import type { PayerResolution } from "@/lib/protect/evidence";
import type { PriceReferenceInput, PriceReferenceV1 } from "@/lib/price-reference/types";

const WINDOW_DAYS = 30;

export type EndpointSnapshotRow = BucketEndpoint & {
  status: string;
};

export type RawPurchaseSnapshotRow = {
  endpointId: string;
  status: string;
  httpStatusPaid: number | null;
  payloadNonEmpty: boolean | null;
  amountUnits: string;
  network: string;
  asset: string;
  attemptedAt: Date;
};

export type PriceReferenceSnapshot = {
  input: PriceReferenceInput;
  now: Date;
  /** Listings considered for window + cohort (may include delisted in window). */
  endpoints: readonly EndpointSnapshotRow[];
  /** Every listing row on origins that appear in the price cohort (no window filter). */
  exclusivityEndpoints: readonly EndpointSnapshotRow[];
  tagsByEndpoint: ReadonlyMap<string, ReadonlySet<CapabilityTag>>;
  inferUntagged: boolean;
  /** When set, listings whose tags were not read stay out of exclusive / Protect. */
  tagsReadFor?: ReadonlySet<string>;
  purchaseRows: readonly RawPurchaseSnapshotRow[];
  protectRows: readonly ProtectOutcomeRow[];
  affiliatedLists: AffiliatedListsState;
  payerByUnitKey: ReadonlyMap<string, PayerResolution>;
};

function sinceFrom(now: Date): Date {
  return new Date(now.getTime() - WINDOW_DAYS * 86_400_000);
}

function mapPurchases(
  purchaseRows: readonly RawPurchaseSnapshotRow[],
  bucketIds: readonly string[],
  network: string | null,
  since: Date,
  now: Date,
): { purchases: PurchaseRow[]; distinct_settled_30d: number; distinct_settled_usd_30d: number } {
  const idSet = new Set(bucketIds);
  const nowMs = now.getTime();
  const sinceMs = since.getTime();
  const inWindow = purchaseRows.filter((r) => {
    if (!idSet.has(r.endpointId)) return false;
    if (!networkMatches(r.network, network)) return false;
    if (r.attemptedAt == null) return false;
    const t = r.attemptedAt.getTime();
    return t >= sinceMs && t <= nowMs;
  });

  const purchases: PurchaseRow[] = inWindow.map((r) => {
    const usd6 = ledgerUnitsToUsd6(r.amountUnits ?? "", r.network, r.asset);
    const eur6 = ledgerUnitsToEur6(r.amountUnits ?? "", r.network, r.asset);
    const amountMicro = usd6 ? usd6ToMicro(usd6) : null;
    const eurcMicro = eur6 ? usd6ToMicro(eur6) : null;
    return {
      endpointId: r.endpointId,
      status: r.status,
      httpStatusPaid: r.httpStatusPaid,
      payloadNonEmpty: r.payloadNonEmpty,
      amountMicro,
      eurcMicro,
    };
  });

  const settledRowsFiltered = inWindow.filter((r) => r.status === "settled");
  const distinct_settled_30d = new Set(settledRowsFiltered.map((r) => r.endpointId)).size;

  const settledUsdEndpoints = new Set(
    purchases
      .filter((p) => p.status === "settled" && p.amountMicro !== null && p.amountMicro > 0n)
      .map((p) => p.endpointId),
  );
  const distinct_settled_usd_30d = settledUsdEndpoints.size;

  return { purchases, distinct_settled_30d, distinct_settled_usd_30d };
}

/** Pure aggregate from a loaded snapshot (same rules as loadBucketAggregate after DB reads). */
export function priceReferenceUnsignedFromSnapshot(
  snapshot: PriceReferenceSnapshot,
): Omit<PriceReferenceV1, "signature_envelope"> {
  const { input, now } = snapshot;
  const since = sinceFrom(now);
  const bucketMatch = { inferUntagged: snapshot.inferUntagged, tagsReadFor: snapshot.tagsReadFor };
  const tagsByEndpoint = snapshot.tagsByEndpoint as Map<string, Set<CapabilityTag>>;

  const endpoints = snapshot.endpoints.filter((e) => listingExistedInWindow(e, since, now));

  const bucketExclusiveOrigins = originsExclusiveToUseBucket(
    snapshot.exclusivityEndpoints,
    input.use_bucket,
    tagsByEndpoint,
    bucketMatch,
  );

  const activeEndpoints = endpoints.filter((e) => e.status === "active" || e.status == null);
  const inBucket = endpointsForPriceCohort(
    activeEndpoints,
    input.use_bucket,
    tagsByEndpoint,
    input.network,
    bucketMatch,
  );
  const listings_n = inBucket.length;
  const bucketIds = inBucket.map((e) => e.id);

  const { purchases, distinct_settled_30d, distinct_settled_usd_30d } =
    bucketIds.length === 0
      ? { purchases: [] as PurchaseRow[], distinct_settled_30d: 0, distinct_settled_usd_30d: 0 }
      : mapPurchases(snapshot.purchaseRows, bucketIds, input.network, since, now);

  const protectOrigins = new Set<string>();
  for (const ep of inBucket) {
    const o = originOf(ep.resourceUrl);
    if (o && bucketExclusiveOrigins.has(o)) protectOrigins.add(o);
  }

  let protectPass = 0;
  let protectFail = 0;
  let protectRatePublishable = false;
  if (protectOrigins.size > 0) {
    const scopedEvidence = filterProtectOutcomesForPriceReference(
      [...snapshot.protectRows],
      protectOrigins,
      input.network,
      now,
    );
    const stats = protectStatsForPriceReference(
      scopedEvidence,
      snapshot.affiliatedLists,
      snapshot.payerByUnitKey,
      now,
    );
    protectPass = stats.protectPass;
    protectFail = stats.protectFail;
    protectRatePublishable = stats.protectRatePublishable;
  }

  const body: BucketAggregateInput = {
    input,
    listings_n,
    distinct_settled_30d,
    distinct_settled_usd_30d,
    purchases,
    protectPass,
    protectFail,
    protectRatePublishable,
  };
  return buildBucketAggregate(body);
}