// call=plain_get のときだけ、候補 id で declared_schema を読む（find SQL は変えない）。
import { sql } from "drizzle-orm";
import type { StoredTerms } from "@/lib/answer-summary/listed-terms";
import type { DeclaredCallSource } from "@/lib/find/declared-call";
import type { Db } from "@/lib/find/reads";
import { uuidArray } from "@/lib/find/pay-with";
import { listingPriceUsd } from "@/lib/find/price-usd";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { canonicalNetworkId } from "@/lib/observatory/chains";
import { deliveredPredicate } from "@/lib/observatory/delivery";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export function declaredSchemaSql(ids: readonly string[]) {
  const idList = uuidArray(ids);
  return sql`
    SELECT e.id::text AS id, e.declared_schema AS declared_schema
    FROM x402_endpoints e
    WHERE e.id = ANY(${idList})`;
}

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

export type DeclaredSchemaReader = (observatoryIds: readonly string[]) => Promise<Map<string, unknown | null>>;

export async function readDeclaredSchemas(db: Db, observatoryIds: readonly string[]): Promise<Map<string, unknown | null>> {
  const out = new Map<string, unknown | null>();
  if (observatoryIds.length === 0) return out;
  const raw = await db.execute(declaredSchemaSql(observatoryIds));
  for (const r of rowsOf(raw)) {
    out.set(String(r.id), (r.declared_schema as unknown) ?? null);
  }
  return out;
}

/** 答えに載せる出品（多くて 10 件）だけ。宣言と、30 日の配達を網ごとに数えた物。 */
export type ListingDetail = {
  declared: DeclaredCallSource;
  deliveredByNetwork: Record<string, number>;
  /** 同じ窓で、最後に届いた購入の時刻（ISO 8601 UTC）。 */
  lastDeliveredAt?: string | null;
  /** その購入の網（CAIP-2）。 */
  lastDeliveredNetwork?: string | null;
  /** 同じ購入の払った額（USD）。ドル建てと分かる資産だけ。 */
  lastDeliveredPaidUsd?: number;
  /** 目録の条件（vet402 が確かめた物ではない）。withTerms で読んだ時だけ。 */
  terms?: StoredTerms;
};
/** windowDays は数える日数。渡さなければ 30 日。 */
export type ListingDetailReader = (ids: readonly string[], windowDays?: number) => Promise<Map<string, ListingDetail>>;

/** delivered_30d と同じ式・同じ窓・同じ公開の条件で、購入の網ごとに数える（足すと delivered_30d になる）。 */
export function listingDetailSql(ids: readonly string[], windowDays: number, withTerms = false) {
  const idList = uuidArray(ids);
  return sql`
    SELECT e.id::text AS id,
           d.declared_schema AS declared_schema,
           d.declared_input AS declared_input,
           ${withTerms ? sql`jsonb_build_object('network', e.network, 'asset', e.price_asset, 'amount', e.price_amount, 'pay_to', e.pay_to, 'raw_accepts', e.raw_accepts, 'last_seen', to_char(e.last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'))` : sql`NULL::jsonb`} AS terms,
           w.delivered_by_network AS delivered_by_network,
           to_char(w.last_delivered_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_delivered_at,
           w.last_delivered_network AS last_delivered_network,
           lp.spent_units::text AS last_delivered_spent_units,
           lp.asset AS last_delivered_asset,
           lp.network AS last_delivered_purchase_network
    FROM x402_endpoints e
    LEFT JOIN LATERAL (
            SELECT jsonb_object_agg(n.network, n.delivered) AS delivered_by_network, max(n.last_at) AS last_delivered_at,
                   (array_agg(n.network ORDER BY n.last_at DESC, n.network ASC))[1] AS last_delivered_network
              FROM (SELECT coalesce(pu.network, 'unknown') AS network, count(*)::int AS delivered, max(pu.attempted_at) AS last_at
                      FROM x402_l1_purchases pu
                     WHERE pu.endpoint_id = e.id
                       AND pu.attempted_at > now() - (${windowDays}::int * interval '1 day')
                       AND ${sql.raw(publicPurchaseVisible("pu"))}
                       AND ${sql.raw(deliveredPredicate("pu"))}
                     GROUP BY 1) n
    ) w ON true
    LEFT JOIN LATERAL (
      SELECT pu.spent_units, pu.asset, pu.network
        FROM x402_l1_purchases pu
       WHERE pu.endpoint_id = e.id
         AND pu.attempted_at > now() - (${windowDays}::int * interval '1 day')
         AND ${sql.raw(publicPurchaseVisible("pu"))}
         AND ${sql.raw(deliveredPredicate("pu"))}
       ORDER BY pu.attempted_at DESC, coalesce(pu.network, 'unknown') ASC
       LIMIT 1
    ) lp ON true
    -- 宣言の無い行（vet402 が帳簿から足した行など）は、同じ resource_key・同じ method の別の行の宣言を読む。
    -- 目録ごとに行が分かれているだけで、同じ売り手の同じ URL の宣言。自分の行が先、次に新しく見た行。
    LEFT JOIN LATERAL (
      SELECT s.declared_schema, s.declared_input
        FROM x402_endpoints s
       WHERE s.resource_key = e.resource_key
         AND s.method IS NOT DISTINCT FROM e.method
         AND s.status = 'active'
         AND (s.declared_schema IS NOT NULL OR s.id = e.id)
       ORDER BY (s.declared_schema IS NOT NULL) DESC, (s.id = e.id) DESC, s.last_seen_at DESC NULLS LAST, s.id
       LIMIT 1
    ) d ON true
    WHERE e.id = ANY(${idList})`;
}

export function deliveredByNetworkOf(raw: unknown): Record<string, number> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw)
      .map(([network, n]) => [network, Number(n)] as const)
      .filter(([, n]) => Number.isInteger(n) && n > 0)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
  );
}

/** 名指しの網で届いた数。網の綴りの違いは同じ網として足す。 */
export const deliveredOn = (byNetwork: Readonly<Record<string, number>>, network: string): number =>
  Object.entries(byNetwork).reduce((sum, [n, count]) => (canonicalNetworkId(n) === canonicalNetworkId(network) ? sum + count : sum), 0);

export async function readListingDetails(db: Db, observatoryIds: readonly string[], windowDays: number, withTerms = false): Promise<Map<string, ListingDetail>> {
  const out = new Map<string, ListingDetail>();
  if (observatoryIds.length === 0) return out;
  const raw = await db.execute(listingDetailSql(observatoryIds, windowDays, withTerms));
  for (const r of rowsOf(raw)) {
    const lastDeliveredAt = typeof r.last_delivered_at === "string" ? r.last_delivered_at : null;
    const purchaseNetwork =
      typeof r.last_delivered_purchase_network === "string" && r.last_delivered_purchase_network !== "unknown"
        ? canonicalNetworkId(r.last_delivered_purchase_network)
        : null;
    const spent = typeof r.last_delivered_spent_units === "string" ? r.last_delivered_spent_units : null;
    const asset = typeof r.last_delivered_asset === "string" ? r.last_delivered_asset : null;
    const paidUsd =
      lastDeliveredAt && purchaseNetwork && spent && asset ? listingPriceUsd(spent, asset, purchaseNetwork) : null;
    out.set(String(r.id), {
      declared: { declaredSchema: r.declared_schema ?? null, declaredInput: r.declared_input ?? null },
      deliveredByNetwork: deliveredByNetworkOf(r.delivered_by_network),
      lastDeliveredAt,
      lastDeliveredNetwork: typeof r.last_delivered_network === "string" && r.last_delivered_network !== "unknown" ? canonicalNetworkId(r.last_delivered_network) : null,
      ...(typeof paidUsd === "number" ? { lastDeliveredPaidUsd: paidUsd } : {}),
      ...(r.terms ? { terms: r.terms as StoredTerms } : {}),
    });
  }
  return out;
}

/** 宣言を読めなくても、検索と確認の答えは返す。読めなかった時は null（call_with が「読めなかった」と言う）。 */
export async function listingDetailsOrEmpty(read: ListingDetailReader | null, ids: readonly string[]): Promise<Map<string, ListingDetail> | null> {
  if (!read || ids.length === 0) return new Map();
  try {
    return await read(ids);
  } catch (error) {
    logServerErrorSafe("find_listing_details", error);
    return null;
  }
}
