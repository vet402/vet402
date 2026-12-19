import { and, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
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
import { countProtectVerdicts, loadProtectAffiliatedLists } from "@/lib/price-reference/protect-bucket";
import { signPriceReference } from "@/lib/price-reference/sign";
import type { PriceReferenceInput, PriceReferenceV1 } from "@/lib/price-reference/types";
import type { ProtectOutcomeRow } from "@/lib/protect/evidence";

const WINDOW_DAYS = 30;

function networkMatches(endpointNetwork: string | null, filter: string | null): boolean {
  if (!filter) return true;
  if (!endpointNetwork) return false;
  return endpointNetwork === filter;
}

type EndpointRow = {
  id: string;
  resourceUrl: string;
  description: string | null;
  network: string | null;
};

type Db = NeonHttpDatabase<typeof schema> | PostgresJsDatabase<typeof schema>;

function matchesBucket(
  ep: EndpointRow,
  useBucket: CapabilityTag,
  tagsByEndpoint: Map<string, Set<CapabilityTag>>,
): boolean {
  const curated = tagsByEndpoint.get(ep.id);
  const inferred = inferUseBucket(ep.resourceUrl, ep.description);
  return curated?.has(useBucket) === true || (!curated?.size && inferred === useBucket);
}

function originOf(resourceUrl: string): string | null {
  try {
    return new URL(resourceUrl).origin;
  } catch {
    return null;
  }
}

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

  const byOrigin = new Map<string, EndpointRow[]>();
  for (const ep of endpoints) {
    if (!networkMatches(ep.network, input.network)) continue;
    const origin = originOf(ep.resourceUrl);
    if (!origin) continue;
    const list = byOrigin.get(origin) ?? [];
    list.push(ep);
    byOrigin.set(origin, list);
  }

  const inBucket: EndpointRow[] = [];
  for (const eps of byOrigin.values()) {
    if (!eps.every((ep) => matchesBucket(ep, input.use_bucket, tagsByEndpoint))) continue;
    for (const ep of eps) {
      if (matchesBucket(ep, input.use_bucket, tagsByEndpoint)) inBucket.push(ep);
    }
  }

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
    const o = originOf(ep.resourceUrl);
    if (o) origins.add(o);
  }

  let protectPass = 0;
  let protectFail = 0;
  if (origins.size > 0) {
    try {
      const affiliatedLists = await loadProtectAffiliatedLists();
      const outcomeRows = await db
        .select({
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
        .where(and(gte(protectOutcomes.decidedAt, since), inArray(protectOutcomes.origin, [...origins])));
      const asEvidence: ProtectOutcomeRow[] = [];
      for (const row of outcomeRows) {
        if (!origins.has(row.origin)) continue;
        asEvidence.push({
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
      const counts = countProtectVerdicts(asEvidence, affiliatedLists);
      protectPass = counts.pass;
      protectFail = counts.fail;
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