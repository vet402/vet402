// 直近に届いた active 出品の L0 を 2 日以内に測り直すための優先組（2027-01-02）。
// 判定の規則は変えない。優先の枠（全体 50・1 ホスト 5・同時 1 件・1 秒間隔）は reprobe-priority と同じ。
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { publicPurchaseVisible } from "./blind";
import { deliveredPredicate } from "./delivery";
import { DELIVERY_LEDGER_ENDPOINT_SOURCE } from "./delivery-ledger-source";
import {
  SELLER_RETEST_REQUEST_SOURCE,
  sellerRetestRequestCatalog,
} from "./seller-retest-requests";
import { notPathTemplateSql } from "./path-template";

/** 最後のプローブがこの時間より古い出品だけ（厳密: probed_at < now() − 40h）。39 時間前は入らない。 */
export const DELIVERED_CADENCE_PROBE_STALE_HOURS = 40;

/** 届いた購入を見る窓（本番実測と同じ 30 日）。31 日前に届いた出品は入らない。 */
export const DELIVERED_CADENCE_DELIVERY_WINDOW_DAYS = 30;

export { DELIVERED_CADENCE_PRIORITY_CLASS } from "./reprobe-priority-const";

const CATALOG_SOURCES = ["cdp_bazaar", "circle_discovery"] as const;

function sellerRequestCatalogArraySql(): SQL {
  const ids = sellerRetestRequestCatalog().map((r) => r.id);
  return sql`ARRAY[${sql.join(ids.map((id) => sql`${id}`), sql`, `)}]::text[]`;
}

/** 行ごとに引かず 1 回で読む（IN。目録は 20 万行を超える）。直近 DELIVERED_CADENCE_DELIVERY_WINDOW_DAYS 日に vet402 が届いたと記録した購入がある（公開可視のみ）。 */
export function deliveredCadenceDeliveredPurchaseSql(endpointAlias = "e"): SQL {
  const e = sql.raw(endpointAlias);
  return sql`${e}.id IN (
    SELECT pu.endpoint_id FROM x402_l1_purchases pu
    WHERE pu.attempted_at > now() - make_interval(days => ${DELIVERED_CADENCE_DELIVERY_WINDOW_DAYS})
      AND ${sql.raw(publicPurchaseVisible("pu"))}
      AND ${sql.raw(deliveredPredicate("pu"))}
  )`;
}

/** seller_retest_request: 依頼表の id と届いた購入が結び付く行だけ測れる。 */
export function sellerRetestProbeableSql(endpointAlias = "e"): SQL {
  const e = sql.raw(endpointAlias);
  const catalog = sellerRequestCatalogArraySql();
  return sql`${e}.id IN (
    SELECT pu.endpoint_id FROM x402_l1_purchases pu
    WHERE pu.raw_response_meta->>'sellerRequestId' = ANY(${catalog})
      AND pu.attempted_at > now() - make_interval(days => ${DELIVERED_CADENCE_DELIVERY_WINDOW_DAYS})
      AND ${sql.raw(publicPurchaseVisible("pu"))}
      AND ${sql.raw(deliveredPredicate("pu"))}
  )`;
}

/**
 * この優先組に載せられる source。cdp_bazaar / circle_discovery / delivery_ledger /
 * 形が分かる seller_retest_request だけ。
 */
export function deliveredCadenceSourceEligibleSql(endpointAlias = "e"): SQL {
  const e = sql.raw(endpointAlias);
  return sql`(
    ${e}.source IN (${sql.join(CATALOG_SOURCES.map((s) => sql`${s}`), sql`, `)})
    OR ${e}.source = ${DELIVERY_LEDGER_ENDPOINT_SOURCE}
    OR (${e}.source = ${SELLER_RETEST_REQUEST_SOURCE} AND ${sellerRetestProbeableSql(endpointAlias)})
  )`;
}

/** reprobePrioritySql の e / latest だけを想定（notPathTemplateSql は e 固定）。 */
export function deliveredCadencePriorityEligibleSql(latestAlias = "latest"): SQL {
  const latest = sql.raw(latestAlias);
  return sql`(
    e.status = 'active'
    AND ${notPathTemplateSql()}
    AND ${latest}.probed_at IS NOT NULL
    AND ${latest}.probed_at < now() - make_interval(hours => ${DELIVERED_CADENCE_PROBE_STALE_HOURS})
    AND ${deliveredCadenceDeliveredPurchaseSql("e")}
    AND ${deliveredCadenceSourceEligibleSql("e")}
  )`;
}

/**
 * まだ測れない seller_retest_request（届いたが依頼表と結び付かない・形が分からない）の数。
 * cron の応答要約用。公開面には出さない。
 */
export function deliveredCadenceUnprobeableCountSql(): SQL {
  return sql`SELECT count(*)::int AS n
    FROM x402_endpoints e
    LEFT JOIN LATERAL (
      SELECT p.probed_at
      FROM x402_l0_probes p
      WHERE p.endpoint_id = e.id
      ORDER BY p.probed_at DESC
      LIMIT 1
    ) latest ON true
    WHERE e.status = 'active'
      AND ${notPathTemplateSql()}
      AND e.source = ${SELLER_RETEST_REQUEST_SOURCE}
      AND ${deliveredCadenceDeliveredPurchaseSql("e")}
      AND NOT ${sellerRetestProbeableSql("e")}
      AND (
        latest.probed_at IS NULL
        OR latest.probed_at < now() - make_interval(hours => ${DELIVERED_CADENCE_PROBE_STALE_HOURS})
      )`;
}

/** まだ測れていない seller_retest_request の件数（cron 要約用）。DB 無しは 0。 */
export async function countDeliveredCadenceUnprobeable(): Promise<number> {
  const db = getDb();
  if (!db) return 0;
  const raw = await db.execute(deliveredCadenceUnprobeableCountSql());
  const row = (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? []))[0] as { n?: number } | undefined;
  return Number(row?.n ?? 0);
}