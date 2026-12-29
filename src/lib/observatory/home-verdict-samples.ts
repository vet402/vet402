// One ALLOW / WARN / BLOCK row each for the home page (eval item 9). BLOCK shows resource_id only.
import { l2ExampleMismatchAt } from "@/lib/decision/rules-version";
import { unstable_cache } from "next/cache";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import {
  assembleSellerFacts,
  l1CountsOf,
  l1NotCountedOf,
  l1TimelineOf,
  SIGNED_STATUSES,
  type ProbeInput,
  type PurchaseInput,
} from "@/lib/decision/seller-facts";
import { daysSinceIso, newestIso } from "@/lib/verdict/purchase-evidence";
import { decide } from "@/lib/decision/decide";
import { homeVerdictTopReason } from "@/lib/decision/home-verdict-top-reason";
import { decidePayer, l1BasisOf, L1_WINDOW_DAYS, type PayerOptions, type Recommendation } from "@/lib/decision/rules";
import { purchaseInputFromL1WindowRow } from "@/lib/decision/l1-window-purchases";
import { groupFeedWindowRows, loadFeedWindowRows } from "@/lib/delivery/sellers-feed";
import { canonicalUrl, resourceId as toResourceId } from "@/lib/ids/canonical";
import { isPlainListingUrl } from "@/lib/ids/volatile-query";
import { HOME_FIRST_ANSWER_MAX_AGE_MS, PUBLIC_READ_REVALIDATE } from "@/lib/observatory/public-read-revalidate";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export type HomeVerdictSampleRow = {
  recommendation: Recommendation;
  /** ALLOW/WARN: canonical URL. BLOCK: sha256 resource_id (no hostname). */
  subjectLabel: string;
  href: string;
  /** Delivered purchases, the same count as delivery.delivered in GET /api/v1/check. */
  delivered: number;
  /** Paid (signed) attempts in the window, the same count as delivery.paid_attempts. */
  attempts: number;
  /**
   * Paid attempts that count for or against the seller (attempts minus the l1_not_counted_* ones).
   * Shown so "0 delivered" with 2 paid and 0 counted does not read as "never tested" (trial feedback 2026-12-07 item 5).
   */
  counted: number;
  topReason: string | null;
  /** Days since the newest signed purchase in the window. Null when none of those rows has a readable time. */
  daysSinceLastPurchase: number | null;
  /** Same window as delivery.paid_attempts. */
  windowDays: number;
};

export type HomeVerdictSamples = {
  readAt: string;
  rows: HomeVerdictSampleRow[];
};

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  if (typeof v === "string") {
    try {
      const p = JSON.parse(v) as unknown;
      return typeof p === "object" && p !== null && !Array.isArray(p) ? (p as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

async function recentProbesByEndpoint(db: NonNullable<ReturnType<typeof getDb>>, endpointIds: string[]): Promise<Map<string, ProbeInput[]>> {
  const out = new Map<string, ProbeInput[]>();
  if (endpointIds.length === 0) return out;
  const idList = sql.join(endpointIds.map((id) => sql`${id}::uuid`), sql`, `);
  const raw = await db.execute(sql`
    WITH ranked AS (
      SELECT endpoint_id::text AS endpoint_id, verdict, probed_at, dialect, fail_reason,
             price_consistent, metadata_consistent,
             row_number() OVER (PARTITION BY endpoint_id ORDER BY probed_at DESC) AS rn
      FROM x402_l0_probes
      WHERE endpoint_id IN (${idList}) AND probed_at > now() - interval '30 days'
    )
    SELECT endpoint_id, verdict, to_char(probed_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS probed_at,
           dialect, fail_reason, price_consistent, metadata_consistent
    FROM ranked
    WHERE rn <= 2
    ORDER BY endpoint_id, probed_at DESC
  `);
  for (const r of rowsOf(raw)) {
    const id = String(r.endpoint_id);
    const probe: ProbeInput = {
      probedAt: String(r.probed_at),
      verdict: String(r.verdict),
      dialect: str(r.dialect),
      failReason: str(r.fail_reason),
      priceAmount: r.price_consistent === false ? "changed" : "declared",
      priceAsset: null,
      payTo: r.metadata_consistent === false ? "changed" : "declared",
    };
    const list = out.get(id) ?? [];
    list.push(probe);
    out.set(id, list);
  }
  return out;
}

/** L2 = mismatch の購入がある出品だけ、目録の宣言の全体を読む（フィードの宣言は input の要約だけで、必須の印を持たない）。 */
async function fullSchemaForMismatch(
  db: NonNullable<ReturnType<typeof getDb>>,
  byEp: ReturnType<typeof groupFeedWindowRows>["byEp"],
): Promise<Map<string, Record<string, unknown> | null>> {
  const ids = [...byEp].filter(([, b]) => b.purchases.some((r) => r.l2_schema === "mismatch")).map(([id]) => id);
  if (ids.length === 0) return new Map();
  const raw = await db.execute(sql`
    SELECT id::text AS id, declared_schema FROM x402_endpoints
    WHERE id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
  `);
  return new Map(rowsOf(raw).map((r) => [String(r.id), asRecord(r.declared_schema)]));
}

function decideForListing(
  probes: ProbeInput[],
  purchases: PurchaseInput[],
  declaredSchema: unknown,
  method: string | null,
  declaredInput: unknown,
) {
  const lastAttemptAt = purchases[0]?.attemptedAt ?? null;
  const lastSigned = purchases.find((p) => p.txHash)?.attemptedAt ?? null;
  const factsInput = {
    probes,
    l0VerdictsBeforeWindow: [] as string[],
    purchases,
    settlements30d: { raw: 0, real: 0, test: 0, uniquePayersReal: 0 },
    payees: [] as string[],
    declaredSchema,
    method,
    declaredInput,
    lastAttemptAt,
    lastSignedAttemptAt: lastSigned,
    lastDeliveredAt: null,
    lastDeliveryOutsideWindow: null,
  };
  const l1Timeline = l1TimelineOf(factsInput);
  const l1NotCounted = l1NotCountedOf(factsInput);
  const out: { l2ExampleMismatch?: boolean } = {};
  const facts = assembleSellerFacts(factsInput, { l1Timeline, out });
  const options: PayerOptions = {
    allowWithoutL1: false,
    operatorBlacklist: false,
    dataDepth: "moderate",
    l1Timeline,
    l1NotCounted,
    l2ExampleMismatch: l2ExampleMismatchAt(out.l2ExampleMismatch, new Date()),
  };
  return { ...decidePayer(facts, options), l1_basis: l1BasisOf(facts, options) };
}

export function sampleRow(
  recommendation: Recommendation,
  resourceUrl: string,
  method: string,
  delivered: number,
  attempts: number,
  topReason: string | null,
  counted: number = attempts,
  daysSinceLastPurchase: number | null = null,
  windowDays: number = L1_WINDOW_DAYS,
): HomeVerdictSampleRow | null {
  if (recommendation === "BLOCK") {
    // BLOCK names no seller: only the sha256 resource_id. No canonical URL means no hash, so no row
    // (never fall back to any part of the URL text).
    if (!canonicalUrl(resourceUrl)) return null;
    const id = toResourceId(method, resourceUrl);
    if (!/^[a-f0-9]{64}$/.test(id)) return null;
    return {
      recommendation,
      subjectLabel: id,
      href: `/api/v1/resources/${id}/decision?role=payer`,
      delivered,
      attempts,
      counted,
      topReason,
      daysSinceLastPurchase,
      windowDays,
    };
  }
  // This URL is printed on the page for everyone.
  if (!isPlainListingUrl(resourceUrl)) return null;
  return {
    recommendation,
    subjectLabel: resourceUrl,
    href: `/api/v1/check?url=${encodeURIComponent(resourceUrl)}${method !== "GET" ? `&method=${encodeURIComponent(method)}` : ""}`,
    delivered,
    attempts,
    counted,
    topReason,
    daysSinceLastPurchase,
    windowDays,
  };
}

/** The rows above are read in bulk without every signal a decision uses, so a sample is shown when the decision itself agrees. */
const MAX_CONFIRMATIONS = 24;

async function decisionFor(endpointId: string): Promise<Recommendation | null> {
  const d = await decide({ role: "payer", observatoryId: endpointId, operatorBlacklist: false, callerMaterial: null, skipScore: true });
  return d?.recommendation ?? null;
}

export async function readHomeVerdictSamples(
  confirm: (endpointId: string) => Promise<Recommendation | null> = decisionFor,
): Promise<HomeVerdictSamples | null> {
  const db = getDb();
  if (!db) return null;
  const readAt = new Date().toISOString();
  const { flat } = await loadFeedWindowRows(db);
  const { byEp, sidesMap } = groupFeedWindowRows(flat);
  const endpointIds = [...byEp.keys()].sort();
  const probesMap = await recentProbesByEndpoint(db, endpointIds);
  const fullSchema = await fullSchemaForMismatch(db, byEp);
  const want = new Set<Recommendation>(["ALLOW", "WARN", "BLOCK"]);
  const found = new Map<Recommendation, HomeVerdictSampleRow>();
  let confirmations = 0;

  for (const endpointId of endpointIds) {
    if (want.size === 0) break;
    const bucket = byEp.get(endpointId);
    if (!bucket) continue;
    const { meta, purchases: pRows } = bucket;
    const sides = sidesMap.get(endpointId);
    const purchases: PurchaseInput[] = pRows.map((r) => purchaseInputFromL1WindowRow(r, sides));
    if (purchases.length === 0) continue;
    const resourceUrl = String(meta.resource_url);
    const method = str(meta.method) ?? "GET";
    const decision = decideForListing(
      probesMap.get(endpointId) ?? [],
      purchases,
      fullSchema.get(endpointId) ?? asRecord(meta.declared_schema_min),
      method,
      asRecord(meta.declared_input),
    );
    const recommendation = decision.recommendation;
    if (!want.has(recommendation) || found.has(recommendation)) continue;
    const endpoint = { declaredSchema: asRecord(meta.declared_schema_min), method, declaredInput: asRecord(meta.declared_input) };
    const counts = l1CountsOf(purchases, endpoint);
    const notCounted = l1NotCountedOf({ purchases, ...endpoint }).total;
    const counted = Math.max(0, counts.paid_attempts - notCounted);
    const topReason = homeVerdictTopReason(decision.recommendation, decision.reason_codes, decision.l1_basis);
    const lastPurchaseAt = newestIso(
      purchases.filter((p) => SIGNED_STATUSES.has(p.status)).map((p) => p.attemptedAt),
    );
    const daysSinceLastPurchase = daysSinceIso(lastPurchaseAt, readAt);
    const row = sampleRow(
      recommendation,
      resourceUrl,
      method,
      counts.delivered,
      counts.paid_attempts,
      topReason,
      counted,
      daysSinceLastPurchase,
      L1_WINDOW_DAYS,
    );
    if (!row) continue;
    if (confirmations >= MAX_CONFIRMATIONS) break;
    confirmations += 1;
    const own = await confirm(endpointId).catch((error) => {
      logServerErrorSafe("home_verdict_confirm", error);
      return null;
    });
    if (own !== recommendation) continue;
    found.set(recommendation, row);
    want.delete(recommendation);
  }

  if (found.size === 0) return null;
  const order: Recommendation[] = ["ALLOW", "WARN", "BLOCK"];
  return {
    readAt,
    rows: order.flatMap((r) => (found.has(r) ? [found.get(r)!] : [])),
  };
}

const readHomeVerdictSamplesCached = unstable_cache(() => readHomeVerdictSamples(), ["home:verdict-samples:v3"], {
  revalidate: PUBLIC_READ_REVALIDATE,
  tags: ["observatory"],
});

export async function getHomeVerdictSamplesCached(): Promise<HomeVerdictSamples | null> {
  try {
    const samples = await readHomeVerdictSamplesCached();
    // The cache hands out an old answer while its refresh keeps failing. A verdict is a statement about now.
    return samples && Date.now() - Date.parse(samples.readAt) <= HOME_FIRST_ANSWER_MAX_AGE_MS ? samples : null;
  } catch (error) {
    logServerErrorSafe("home_verdict_samples", error);
    return null;
  }
}