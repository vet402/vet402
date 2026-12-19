import { and, eq, gte, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import type { CapabilityTag } from "@/lib/discovery/capability-tags";
import type { NeonHttpDatabase } from "drizzle-orm/neon-http";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type * as schema from "@/lib/db/schema";
import {
  protectOutcomes,
  x402EndpointCapabilityTags,
  x402Endpoints,
  x402L1Purchases,
} from "@/lib/db/schema";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import {
  endpointsForPriceCohort,
  listingExistedInWindow,
  originOf,
  originsExclusiveToUseBucket,
} from "@/lib/price-reference/bucket-membership";
import { buildBucketAggregate } from "@/lib/price-reference/aggregate";
import {
  priceReferenceUnsignedFromSnapshot,
  type EndpointSnapshotRow,
  type RawPurchaseSnapshotRow,
} from "@/lib/price-reference/snapshot";
import { buildAffiliatedListsState } from "@/lib/protect/affiliated-lists";
import { loadPayerResolutionsForRows } from "@/lib/protect/outcomes-read";
import { signPriceReference } from "@/lib/price-reference/sign";
import type { PriceReferenceInput, PriceReferenceV1 } from "@/lib/price-reference/types";
import type { PayerResolution, ProtectOutcomeRow } from "@/lib/protect/evidence";

const WINDOW_DAYS = 30;

function escapeLikePattern(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

function originResourceUrlMatch(origin: string): SQL {
  const escaped = escapeLikePattern(origin);
  return or(
    eq(x402Endpoints.resourceUrl, origin),
    sql`${x402Endpoints.resourceUrl} LIKE ${`${escaped}/%`} ESCAPE '\\'`,
    sql`${x402Endpoints.resourceUrl} LIKE ${`${escaped}?%`} ESCAPE '\\'`,
    sql`${x402Endpoints.resourceUrl} LIKE ${`${escaped}#%`} ESCAPE '\\'`,
  )!;
}

type EndpointRow = {
  id: string;
  resourceUrl: string;
  description: string | null;
  network: string | null;
  status: string;
  lastSeenAt: Date | null;
  delistedAt: Date | null;
  firstSeenAt: Date | null;
};

type Db = NeonHttpDatabase<typeof schema> | PostgresJsDatabase<typeof schema>;

export async function loadBucketAggregate(
  db: Db,
  input: PriceReferenceInput,
  now = new Date(),
): Promise<PriceReferenceV1 | null> {
  const since = new Date(now.getTime() - WINDOW_DAYS * 86_400_000);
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
      or(
        eq(x402Endpoints.status, "active"),
        gte(x402Endpoints.lastSeenAt, since),
        gte(x402Endpoints.delistedAt, since),
        and(isNull(x402Endpoints.lastSeenAt), isNull(x402Endpoints.delistedAt)),
      ),
    );

  const endpoints = loaded.filter((e) => listingExistedInWindow(e, since, now));

  if (endpoints.length === 0) {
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

  const endpointIds = endpoints.map((e) => e.id);
  let tagRows: { endpointId: string; useBucket: string }[] = [];
  let inferUntagged = true;
  let tagsReadFor: Set<string> | undefined;
  try {
    tagRows = await db
      .select({
        endpointId: x402EndpointCapabilityTags.endpointId,
        useBucket: x402EndpointCapabilityTags.useBucket,
      })
      .from(x402EndpointCapabilityTags)
      .where(inArray(x402EndpointCapabilityTags.endpointId, endpointIds));
    tagsReadFor = new Set(endpointIds);
  } catch (error) {
    if (isMissingSchemaError(error)) {
      tagRows = [];
    } else {
      throw error;
    }
  }

  const tagsByEndpoint = new Map<string, Set<CapabilityTag>>();
  const mergeTagRows = (rows: { endpointId: string; useBucket: string }[]) => {
    for (const row of rows) {
      const set = tagsByEndpoint.get(row.endpointId) ?? new Set();
      set.add(row.useBucket as CapabilityTag);
      tagsByEndpoint.set(row.endpointId, set);
    }
  };
  mergeTagRows(tagRows);

  const activeEndpoints = endpoints.filter((e) => e.status === "active" || e.status == null);
  const inBucket = endpointsForPriceCohort(
    activeEndpoints,
    input.use_bucket,
    tagsByEndpoint,
    input.network,
    { inferUntagged, tagsReadFor },
  ) as EndpointRow[];

  const cohortOrigins = new Set<string>();
  for (const ep of inBucket) {
    const o = originOf(ep.resourceUrl);
    if (o) cohortOrigins.add(o);
  }

  let exclusivityEndpoints: EndpointSnapshotRow[] = endpoints;
  if (cohortOrigins.size > 0) {
    const originList = [...cohortOrigins];
    const extra = await db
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
      .where(or(...originList.map((origin) => originResourceUrlMatch(origin))));
    const byId = new Map<string, EndpointSnapshotRow>();
    for (const row of [...endpoints, ...extra]) {
      const origin = originOf(row.resourceUrl);
      if (origin && cohortOrigins.has(origin)) byId.set(row.id, row);
    }
    exclusivityEndpoints = [...byId.values()];
  }

  if (tagsReadFor) {
    const unreadIds = exclusivityEndpoints.map((e) => e.id).filter((id) => !tagsReadFor!.has(id));
    if (unreadIds.length > 0) {
      try {
        const extraTagRows = await db
          .select({
            endpointId: x402EndpointCapabilityTags.endpointId,
            useBucket: x402EndpointCapabilityTags.useBucket,
          })
          .from(x402EndpointCapabilityTags)
          .where(inArray(x402EndpointCapabilityTags.endpointId, unreadIds));
        mergeTagRows(extraTagRows);
        for (const id of unreadIds) tagsReadFor.add(id);
      } catch (error) {
        if (!isMissingSchemaError(error)) throw error;
      }
    }
  }

  const bucketIds = inBucket.map((e) => e.id);
  let purchaseRows: RawPurchaseSnapshotRow[] = [];
  if (bucketIds.length > 0) {
    const rawPurchases = await db
      .select({
        endpointId: x402L1Purchases.endpointId,
        status: x402L1Purchases.status,
        httpStatusPaid: x402L1Purchases.httpStatusPaid,
        payloadNonEmpty: x402L1Purchases.payloadNonEmpty,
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
      (r): r is RawPurchaseSnapshotRow =>
        r.amountUnits != null &&
        r.network != null &&
        r.asset != null &&
        r.attemptedAt != null,
    );
  }

  const protectOrigins = new Set<string>();
  const bucketExclusiveOrigins = originsExclusiveToUseBucket(
    exclusivityEndpoints,
    input.use_bucket,
    tagsByEndpoint,
    { inferUntagged, tagsReadFor },
  );
  for (const ep of inBucket) {
    const o = originOf(ep.resourceUrl);
    if (o && bucketExclusiveOrigins.has(o)) protectOrigins.add(o);
  }

  let protectRows: ProtectOutcomeRow[] = [];
  let payerByUnitKey = new Map<string, PayerResolution>();
  const affiliatedLists = await buildAffiliatedListsState();
  if (protectOrigins.size > 0) {
    const protectWhere: SQL[] = [
      gte(protectOutcomes.decidedAt, since),
      lte(protectOutcomes.decidedAt, now),
      inArray(protectOutcomes.origin, [...protectOrigins]),
    ];
    if (input.network) {
      protectWhere.push(eq(protectOutcomes.chain, input.network));
    }
    const outcomeRows = await db
      .select({
        idempotencyKey: protectOutcomes.idempotencyKey,
        paymentInfoHash: protectOutcomes.paymentInfoHash,
        itemIndex: protectOutcomes.itemIndex,
        lane: protectOutcomes.lane,
        amount: protectOutcomes.amount,
        verdict: protectOutcomes.verdict,
        reasonCodes: protectOutcomes.reasonCodes,
        captureTxHash: protectOutcomes.captureTxHash,
        voidTxHash: protectOutcomes.voidTxHash,
        decidedAt: protectOutcomes.decidedAt,
        affiliated: protectOutcomes.affiliated,
        origin: protectOutcomes.origin,
        receiver: protectOutcomes.receiver,
        chain: protectOutcomes.chain,
      })
      .from(protectOutcomes)
      .where(and(...protectWhere));
    for (const row of outcomeRows) {
      protectRows.push({
        idempotencyKey: row.idempotencyKey,
        paymentInfoHash: row.paymentInfoHash,
        itemIndex: row.itemIndex,
        lane: row.lane,
        amount: row.amount,
        verdict: row.verdict as "pass" | "fail",
        reasonCodes: Array.isArray(row.reasonCodes) ? (row.reasonCodes as string[]) : [],
        captureTxHash: row.captureTxHash,
        voidTxHash: row.voidTxHash,
        decidedAt: row.decidedAt.toISOString(),
        affiliated: row.affiliated,
        origin: row.origin,
        receiver: row.receiver,
        chain: row.chain,
      });
    }
    payerByUnitKey = await loadPayerResolutionsForRows(db, protectRows);
  }

  const unsigned = priceReferenceUnsignedFromSnapshot({
    input,
    now,
    endpoints,
    exclusivityEndpoints,
    tagsByEndpoint,
    inferUntagged,
    tagsReadFor,
    purchaseRows,
    protectRows,
    affiliatedLists,
    payerByUnitKey,
  });
  return signPriceReference(unsigned, now);
}