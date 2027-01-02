// 直近に届いた active 出品の L0 を 2 日以内に測り直すための優先組（2027-01-02）。
// 判定の規則は変えない。優先の枠（全体 50・1 ホスト 5・同時 1 件・1 秒間隔）は reprobe-priority と同じ。
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { publicPurchaseVisible } from "./blind";
import { declarationFreshnessSelectSql } from "./declaration-current";
import { deliveredPredicate } from "./delivery";
import { needsRuleChangeReprobeSql } from "./l0-rule-change";
import {
  SELLER_RETEST_REQUEST_SOURCE,
  sellerRetestRequestCatalog,
} from "./seller-retest-requests";
import { notPathTemplateSql } from "./path-template";

/** 最後のプローブがこの時間より古い出品だけ（厳密: probed_at < now() − 40h）。39 時間前は入らない。 */
export const DELIVERED_CADENCE_PROBE_STALE_HOURS = 40;

/** 届いた購入を見る窓（本番実測と同じ 30 日）。31 日前に届いた出品は入らない。 */
export const DELIVERED_CADENCE_DELIVERY_WINDOW_DAYS = 30;

/** coverage の回だけ: 届いた店を先頭に置く SELECT の 1 回あたりの上限。 */
export const DELIVERED_CADENCE_PER_COVERAGE_RUN = 200;

/** coverage の回だけ: 届いた店の専用 SELECT に待つ上限（ms）。切れても普通の候補で走る。 */
export const DELIVERED_CADENCE_COVERAGE_SELECT_CAP_MS = 5_000;

export { DELIVERED_CADENCE_PRIORITY_CLASS } from "./reprobe-priority-const";

function sellerRequestCatalogArraySql(): SQL {
  const ids = sellerRetestRequestCatalog().map((r) => r.id);
  return sql`ARRAY[${sql.join(ids.map((id) => sql`${id}`), sql`, `)}]::text[]`;
}

/** 直近 DELIVERED_CADENCE_DELIVERY_WINDOW_DAYS 日の届いた購入行（pu 別名）。公開の条件は、購入を読む文の側に書く。 */
export function deliveredCadenceRecentDeliveredPurchaseWhereSql(purchaseAlias = "pu"): SQL {
  const pu = sql.raw(purchaseAlias);
  return sql`${pu}.attempted_at > now() - make_interval(days => ${DELIVERED_CADENCE_DELIVERY_WINDOW_DAYS})
      AND ${sql.raw(deliveredPredicate(purchaseAlias))}`;
}

/** 直近 DELIVERED_CADENCE_DELIVERY_WINDOW_DAYS 日に届いたと記録した購入の endpoint_id（公開可視のみ）。 */
export function deliveredCadenceRecentDeliveredEndpointIdsSql(): SQL {
  return sql`SELECT pu.endpoint_id FROM x402_l1_purchases pu
    WHERE ${sql.raw(publicPurchaseVisible("pu"))} AND ${deliveredCadenceRecentDeliveredPurchaseWhereSql("pu")}`;
}

/** 行ごとに引かず 1 回で読む（IN。目録は 20 万行を超える）。 */
export function deliveredCadenceDeliveredPurchaseSql(endpointAlias = "e"): SQL {
  const e = sql.raw(endpointAlias);
  return sql`${e}.id IN (${deliveredCadenceRecentDeliveredEndpointIdsSql()})`;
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

/** source は問わない。seller_retest_request だけは、依頼の形（method・本文・クエリ）で送れる行に限る（送る形は probe-runner の probeTargetFor）。 */
export function deliveredCadenceSourceEligibleSql(endpointAlias = "e"): SQL {
  const e = sql.raw(endpointAlias);
  return sql`(${e}.source <> ${SELLER_RETEST_REQUEST_SOURCE} OR ${sellerRetestProbeableSql(endpointAlias)})`;
}

/** active・テンプレートでない・古い／無い測定・測れる source（届いた購入の有無は別）。 */
export function deliveredCadenceEndpointProbeEligibleSql(latestAlias = "latest"): SQL {
  const latest = sql.raw(latestAlias);
  return sql`(
    e.status = 'active'
    AND ${notPathTemplateSql()}
    AND (${latest}.probed_at IS NULL OR ${latest}.probed_at < now() - make_interval(hours => ${DELIVERED_CADENCE_PROBE_STALE_HOURS}))
    AND ${deliveredCadenceSourceEligibleSql("e")}
  )`;
}

/** reprobePrioritySql の e / latest だけを想定（notPathTemplateSql は e 固定）。 */
export function deliveredCadencePriorityEligibleSql(latestAlias = "latest"): SQL {
  return sql`(
    ${deliveredCadenceEndpointProbeEligibleSql(latestAlias)}
    AND ${deliveredCadenceDeliveredPurchaseSql("e")}
  )`;
}

/**
 * coverage の回: 目録を読まず直近の届いた購入から endpoint を拾う SELECT（mapRow と同じ列）。
 * 購入の条件は deliveredCadenceRecentDeliveredEndpointIdsSql、出品側は deliveredCadenceEndpointProbeEligibleSql。
 */
export function deliveredCadenceCoverageSelectSql(limit = DELIVERED_CADENCE_PER_COVERAGE_RUN): SQL {
  return sql`
    WITH delivered_cadence_ids AS (
      SELECT DISTINCT pu.endpoint_id AS id
      FROM x402_l1_purchases pu
      WHERE ${sql.raw(publicPurchaseVisible("pu"))} AND ${deliveredCadenceRecentDeliveredPurchaseWhereSql("pu")}
    )
    SELECT e.id, e.resource_url, e.method, e.pay_to, e.network,
           e.price_amount, e.price_asset, e.source, ${declarationFreshnessSelectSql("e")},
           ${needsRuleChangeReprobeSql("e")} AS rule_change_reprobe
    FROM delivered_cadence_ids d
    INNER JOIN x402_endpoints e ON e.id = d.id
    LEFT JOIN LATERAL (
      SELECT p.probed_at
      FROM x402_l0_probes p
      WHERE p.endpoint_id = e.id
      ORDER BY p.probed_at DESC
      LIMIT 1
    ) latest ON true
    WHERE ${deliveredCadenceEndpointProbeEligibleSql("latest")}
    ORDER BY latest.probed_at ASC NULLS FIRST, e.first_seen_at ASC, e.id ASC
    LIMIT ${limit}
  `;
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
