import { and, eq, gte, inArray } from "drizzle-orm";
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
import { inferUseBucket } from "@/lib/price-reference/infer-bucket";
import { ledgerUnitsToUsd6, usd6ToMicro } from "@/lib/price-reference/ledger-usd";
import { signPriceReference } from "@/lib/price-reference/sign";
import type { PriceReferenceInput, PriceReferenceV1 } from "@/lib/price-reference/types";

const WINDOW_DAYS = 30;

function networkMatches(endpointNetwork: string | null, filter: string | null): boolean {
  if (!filter) return true;
  if (!endpointNetwork) return true;
  return endpointNetwork === filter;
}

type EndpointRow = {
  id: string;
  resourceUrl: string;
  description: string | null;
  network: string | null;
};

type Db = NeonHttpDatabase<typeof schema> | PostgresJsDatabase<typeof schema>;

export async function loadBucketAggregate(
  db: Db,
  input: PriceReferenceInput,
  now = new Date(),
): Promise<PriceReferenceV1 | null> {
  const since = new Date(now.getTime() - WINDOW_DAYS * 86_400_000);
  const endpoints = await db
    .select({
      id: x402Endpoints.id,
      resourceUrl: x402Endpoints.resourceUrl,
      description: x402Endpoints.description,
      network: x402Endpoints.network,
    })
    .from(x402Endpoints)
    .where(eq(x402Endpoints.status, "active"));

  if (endpoints.length === 0) {
    const unsigned = buildBucketAggregate({
      input,
      listings_n: 0,
      distinct_settled_30d: 0,
      purchases: [],
      protectPass: 0,
      protectFail: 0,
    });
    return signPriceReference(unsigned, now);
  }

  const endpointIds = endpoints.map((e) => e.id);
  let tagRows: { endpointId: string; useBucket: string }[] = [];
  try {
    tagRows = await db
      .select({
        endpointId: x402EndpointCapabilityTags.endpointId,
        useBucket: x402EndpointCapabilityTags.useBucket,
      })
      .from(x402EndpointCapabilityTags)
      .where(inArray(x402EndpointCapabilityTags.endpointId, endpointIds));
  } catch {
    tagRows = [];
  }

  const tagsByEndpoint = new Map<string, Set<CapabilityTag>>();
  for (const row of tagRows) {
    if (row.useBucket !== input.use_bucket) continue;
    const set = tagsByEndpoint.get(row.endpointId) ?? new Set();
    set.add(row.useBucket as CapabilityTag);
    tagsByEndpoint.set(row.endpointId, set);
  }

  const inBucket: EndpointRow[] = [];
  for (const ep of endpoints) {
    if (!networkMatches(ep.network, input.network)) continue;
    const curated = tagsByEndpoint.get(ep.id);
    const inferred = inferUseBucket(ep.resourceUrl, ep.description);
    const matches =
      curated?.has(input.use_bucket) || (!curated?.size && inferred === input.use_bucket);
    if (matches) inBucket.push(ep);
  }

  const bucketIds = inBucket.map((e) => e.id);
  const listings_n = inBucket.length;

  let purchases: PurchaseRow[] = [];
  let distinct_settled_30d = 0;

  if (bucketIds.length > 0) {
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
      .from(x402L1Purchases)
      .where(and(inArray(x402L1Purchases.endpointId, bucketIds), gte(x402L1Purchases.attemptedAt, since)));

  purchases = purchaseRows
    .filter((r) => networkMatches(r.network, input.network))
    .map((r) => {
      const usd6 = ledgerUnitsToUsd6(r.amountUnits ?? "", r.network, r.asset);
      const amountMicro = usd6 ? usd6ToMicro(usd6) : null;
      return {
        endpointId: r.endpointId,
        status: r.status,
        httpStatusPaid: r.httpStatusPaid,
        payloadNonEmpty: r.payloadNonEmpty,
        amountMicro,
      };
    });

    const settledEndpoints = new Set(
      purchaseRows.filter((r) => r.status === "settled" && networkMatches(r.network, input.network)).map((r) => r.endpointId),
    );
    distinct_settled_30d = settledEndpoints.size;
  }

  const origins = new Set<string>();
  for (const ep of inBucket) {
    try {
      origins.add(new URL(ep.resourceUrl).origin);
    } catch {
      /* skip */
    }
  }

  let protectPass = 0;
  let protectFail = 0;
  if (origins.size > 0) {
    try {
      const outcomeRows = await db
        .select({
          verdict: protectOutcomes.verdict,
          affiliated: protectOutcomes.affiliated,
          lane: protectOutcomes.lane,
          origin: protectOutcomes.origin,
          decidedAt: protectOutcomes.decidedAt,
        })
        .from(protectOutcomes)
        .where(and(gte(protectOutcomes.decidedAt, since), inArray(protectOutcomes.origin, [...origins])));
      for (const row of outcomeRows) {
        if (row.lane === "anvil" || row.affiliated) continue;
        if (!origins.has(row.origin)) continue;
        if (row.verdict === "pass") protectPass++;
        else if (row.verdict === "fail") protectFail++;
      }
    } catch {
      protectPass = 0;
      protectFail = 0;
    }
  }

  const body: BucketAggregateInput = {
    input,
    listings_n,
    distinct_settled_30d,
    purchases,
    protectPass,
    protectFail,
  };
  const unsigned = buildBucketAggregate(body);
  return signPriceReference(unsigned, now);
}