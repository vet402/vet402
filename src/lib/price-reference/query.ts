import { and, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { CapabilityTag } from "@/lib/discovery/capability-tags";
import type { NeonHttpDatabase } from "drizzle-orm/neon-http";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "@/lib/db/schema";
import {
  x402EndpointCapabilityTags,
  x402Endpoints,
  x402L1Purchases,
} from "@/lib/db/schema";
import { asyncResultDeliveredPredicate } from "@/lib/observatory/delivery";
import { listingExistedInWindow } from "@/lib/price-reference/bucket-membership";
import { buildBucketAggregate } from "@/lib/price-reference/aggregate";
import {
  priceReferenceUnsignedFromSnapshot,
  type RawPurchaseSnapshotRow,
} from "@/lib/price-reference/snapshot";
import { verifiedEmptyAffiliatedListsState } from "@/lib/protect/affiliated-lists";
import { signPriceReference } from "@/lib/price-reference/sign";
import type { PriceReferenceInput, PriceReferenceV1 } from "@/lib/price-reference/types";

const WINDOW_DAYS = 30;

type Db = NeonHttpDatabase<typeof schema> | PostgresJsDatabase<typeof schema>;

function emptySigned(input: PriceReferenceInput, now: Date): PriceReferenceV1 | null {
  const unsigned = buildBucketAggregate({
    input,
    listings_n: 0,
    distinct_settled_30d: 0,
    distinct_settled_usd_30d: 0,
    purchases: [],
    protectPass: 0,
    protectFail: 0,
  });
  return signPriceReference(unsigned, now);
}

/**
 * Signed cohort is operator-tagged listings for the requested bucket.
 * SQL filters on x402_endpoint_capability_tags.use_bucket (indexed) so each
 * request does not read the full active catalog. Tag rows JOIN x402_endpoints
 * so a leftover tag whose listing is gone stays out of the signed cohort.
 * A process cache would still miss on first request and could serve a stale
 * signed price.
 */
export async function loadBucketAggregate(
  db: Db,
  input: PriceReferenceInput,
  now = new Date(),
): Promise<PriceReferenceV1 | null> {
  const since = new Date(now.getTime() - WINDOW_DAYS * 86_400_000);

  const bucketTagRows = await db
    .select({
      endpointId: x402EndpointCapabilityTags.endpointId,
      useBucket: x402EndpointCapabilityTags.useBucket,
    })
    .from(x402EndpointCapabilityTags)
    .innerJoin(x402Endpoints, eq(x402EndpointCapabilityTags.endpointId, x402Endpoints.id))
    .where(eq(x402EndpointCapabilityTags.useBucket, input.use_bucket));

  const taggedIds = [...new Set(bucketTagRows.map((row) => row.endpointId))];
  if (taggedIds.length === 0) {
    return emptySigned(input, now);
  }

  const loaded = await db
    .select({
      id: x402Endpoints.id,
      resourceUrl: x402Endpoints.resourceUrl,
      description: x402Endpoints.description,
      network: x402Endpoints.network,
      status: x402Endpoints.status,
      lastSeenAt: x402Endpoints.lastSeenAt,
      delistedAt: x402Endpoints.delistedAt,
      firstSeenAt: x402Endpoints.firstSeenAt,
    })
    .from(x402Endpoints)
    .where(
      and(
        inArray(x402Endpoints.id, taggedIds),
        or(
          eq(x402Endpoints.status, "active"),
          gte(x402Endpoints.lastSeenAt, since),
          gte(x402Endpoints.delistedAt, since),
          and(isNull(x402Endpoints.lastSeenAt), isNull(x402Endpoints.delistedAt)),
        ),
      ),
    );

  const endpoints = loaded.filter((e) => listingExistedInWindow(e, since, now));
  const endpointIds = endpoints.map((e) => e.id);

  let tagRows: { endpointId: string; useBucket: string }[] = bucketTagRows.filter((row) =>
    endpointIds.includes(row.endpointId),
  );
  if (endpointIds.length > 0) {
    tagRows = await db
      .select({
        endpointId: x402EndpointCapabilityTags.endpointId,
        useBucket: x402EndpointCapabilityTags.useBucket,
      })
      .from(x402EndpointCapabilityTags)
      .innerJoin(x402Endpoints, eq(x402EndpointCapabilityTags.endpointId, x402Endpoints.id))
      .where(inArray(x402EndpointCapabilityTags.endpointId, endpointIds));
  }

  const tagsByEndpoint = new Map<string, Set<CapabilityTag>>();
  for (const row of tagRows) {
    const set = tagsByEndpoint.get(row.endpointId) ?? new Set();
    set.add(row.useBucket as CapabilityTag);
    tagsByEndpoint.set(row.endpointId, set);
  }

  const bucketIds = endpoints.filter((e) => e.status === "active").map((e) => e.id);

  let purchaseRows: RawPurchaseSnapshotRow[] = [];
  if (bucketIds.length > 0) {
    const rawPurchases = await db
      .select({
        endpointId: x402L1Purchases.endpointId,
        status: x402L1Purchases.status,
        httpStatusPaid: x402L1Purchases.httpStatusPaid,
        payloadNonEmpty: x402L1Purchases.payloadNonEmpty,
        asyncResultDelivered: sql<boolean | null>`${sql.raw(asyncResultDeliveredPredicate("x402_l1_purchases"))}`,
        amountUnits: x402L1Purchases.amountUnits,
        network: x402L1Purchases.network,
        asset: x402L1Purchases.asset,
        attemptedAt: x402L1Purchases.attemptedAt,
      })
      .from(x402L1Purchases) /* blind-allow: price_reference aggregate excludes future blind_until in where */
      .where(
        and(
          inArray(x402L1Purchases.endpointId, bucketIds),
          gte(x402L1Purchases.attemptedAt, since),
          lte(x402L1Purchases.attemptedAt, now),
          or(isNull(x402L1Purchases.blindUntil), lte(x402L1Purchases.blindUntil, sql`now()`)),
        ),
      );
    purchaseRows = rawPurchases.filter(
      (r): r is RawPurchaseSnapshotRow & { asyncResultDelivered: boolean | null } =>
        r.amountUnits != null &&
        r.network != null &&
        r.asset != null &&
        r.attemptedAt != null,
    );
  }

  const unsigned = priceReferenceUnsignedFromSnapshot({
    input,
    now,
    endpoints,
    exclusivityEndpoints: endpoints,
    tagsByEndpoint,
    inferUntagged: false,
    tagsReadFor: new Set(endpointIds),
    purchaseRows,
    protectRows: [],
    affiliatedLists: verifiedEmptyAffiliatedListsState(),
    payerByUnitKey: new Map(),
  });
  return signPriceReference(unsigned, now);
}
