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
import { buildBucketAggregate, type BucketAggregateInput, type PurchaseRow } from "@/lib/price-reference/aggregate";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import {
  endpointsForPriceCohort,
  listingExistedInWindow,
  networkMatches,
  originOf,
  originsExclusiveToUseBucket,
} from "@/lib/price-reference/bucket-membership";
import { ledgerUnitsToEur6, ledgerUnitsToUsd6, usd6ToMicro } from "@/lib/price-reference/ledger-usd";
import {
  filterProtectOutcomesForPriceReference,
  protectStatsForPriceReference,
} from "@/lib/price-reference/protect-bucket";
import { buildAffiliatedListsState } from "@/lib/protect/affiliated-lists";
import { loadPayerResolutionsForRows } from "@/lib/protect/outcomes-read";
import { signPriceReference } from "@/lib/price-reference/sign";
import type { PriceReferenceInput, PriceReferenceV1 } from "@/lib/price-reference/types";
import type { ProtectOutcomeRow } from "@/lib/protect/evidence";

const WINDOW_DAYS = 30;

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
  try {
    tagRows = await db
      .select({
        endpointId: x402EndpointCapabilityTags.endpointId,
        useBucket: x402EndpointCapabilityTags.useBucket,
      })
      .from(x402EndpointCapabilityTags)
      .where(inArray(x402EndpointCapabilityTags.endpointId, endpointIds));
  } catch (error) {
    if (isMissingSchemaError(error)) {
      tagRows = [];
    } else {
      tagRows = [];
      inferUntagged = false;
    }
  }

  const tagsByEndpoint = new Map<string, Set<CapabilityTag>>();
  for (const row of tagRows) {
    const set = tagsByEndpoint.get(row.endpointId) ?? new Set();
    set.add(row.useBucket as CapabilityTag);
    tagsByEndpoint.set(row.endpointId, set);
  }

  const bucketMatch = { inferUntagged };
  const bucketExclusiveOrigins = originsExclusiveToUseBucket(
    endpoints,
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
  ) as EndpointRow[];

  const bucketIds = inBucket.map((e) => e.id);
  const listings_n = inBucket.length;

  let purchases: PurchaseRow[] = [];
  let distinct_settled_30d = 0;

  if (bucketIds.length > 0) {
    // blind-allow: aggregate purchase stats for signed price_reference; exclude active blind rows (same rule as public readers)
    const purchaseRows = await db
      .select({
        endpointId: x402L1Purchases.endpointId,
        status: x402L1Purchases.status,
        httpStatusPaid: x402L1Purchases.httpStatusPaid,
        payloadNonEmpty: x402L1Purchases.payloadNonEmpty,
        amountUnits: x402L1Purchases.amountUnits,
        network: x402L1Purchases.network,
        asset: x402L1Purchases.asset,
      })
      .from(x402L1Purchases) /* blind-allow: price_reference aggregate excludes future blind_until in where */
      .where(
        and(
          inArray(x402L1Purchases.endpointId, bucketIds),
          gte(x402L1Purchases.attemptedAt, since),
          or(isNull(x402L1Purchases.blindUntil), lte(x402L1Purchases.blindUntil, sql`now()`)),
        ),
      );

    purchases = purchaseRows
      .filter((r) => networkMatches(r.network, input.network))
      .map((r) => {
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

    const settledRowsFiltered = purchaseRows.filter(
      (r) => r.status === "settled" && networkMatches(r.network, input.network),
    );
    distinct_settled_30d = new Set(settledRowsFiltered.map((r) => r.endpointId)).size;
  }

  const settledUsdEndpoints = new Set(
    purchases
      .filter((p) => p.status === "settled" && p.amountMicro !== null && p.amountMicro > 0n)
      .map((p) => p.endpointId),
  );
  const distinct_settled_usd_30d = settledUsdEndpoints.size;

  const protectOrigins = new Set<string>();
  for (const ep of inBucket) {
    const o = originOf(ep.resourceUrl);
    if (o && bucketExclusiveOrigins.has(o)) protectOrigins.add(o);
  }

  let protectPass = 0;
  let protectFail = 0;
  let protectRatePublishable = false;
  if (protectOrigins.size > 0) {
    const affiliatedLists = await buildAffiliatedListsState();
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
    const asEvidence: ProtectOutcomeRow[] = [];
    for (const row of outcomeRows) {
      const evidenceRow = {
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
      };
      asEvidence.push(evidenceRow);
    }
    const scopedEvidence = filterProtectOutcomesForPriceReference(
      asEvidence,
      protectOrigins,
      input.network,
      now,
    );
    const payerByUnitKey = await loadPayerResolutionsForRows(db, scopedEvidence);
    const stats = protectStatsForPriceReference(scopedEvidence, affiliatedLists, payerByUnitKey, now);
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
  const unsigned = buildBucketAggregate(body);
  return signPriceReference(unsigned, now);
}