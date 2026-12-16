// ============================================================
// 売り手枠のある host への、フォームの測り直しの申し込み（waitlist_entries の seller_retest）を、
// 売り手依頼のレーン（l1-runner の seller_request_lane）の依頼に変える（2026-12-14 監査 中4）。
// 入口: sellerPlanWaitlistRetestRequests。呼び手: l1-runner。
// 注意: 枠の期限内の host だけ。枠の期間 1 回につき host ごとに 1 回、目録の Base・USDC・GET・1 回の上限以内の
// 一番安い listing を買う。並びは pendingSellerRetestRequests が枠の host を先にする（1 回の実行で最大
// SELLER_PLAN_PRIORITY_SLOTS_PER_RUN 件・host ごとに 1 件）。1 回の上限（SELLER_RETEST_MAX_PER_RUN）は変えない。
// 枠の無い host の申し込みは今までどおり手で SELLER_RETEST_REQUESTS に足す（ここでは買わない）。
// ============================================================
import { sql, type SQL } from "drizzle-orm";

import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { sellerHostResourceKeyWhere } from "@/lib/sellers/host";

import { notSellerRetestRequestSourceSql, type SellerRetestRequest } from "./seller-retest-requests";

type Exec = { execute(q: SQL): Promise<unknown> };

const BASE_CAIP2 = "eip155:8453";
const BASE_USDC_LOWER = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

export const SELLER_PLAN_WAITLIST_REQUEST_PREFIX = "plan-waitlist:";

function rowsOf<T>(raw: unknown): T[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];
}

type Listing = { resource_url: string; pay_to: string; price_amount: string };

/**
 * 届ける側（この口）が買える listing の条件。目録で active・Base・USDC・GET（method 無しを含む）・https・
 * payTo が 0x 40 桁・額が整数で 1 回の上限（maxUnits）以内。
 * 売り手枠の払う前の関門（seller-plan-pg の listed）も、この式をそのまま使う。二重に書かない（2026-12-14 監査 中A）。
 * 呼び手は x402_endpoints を e として読むこと。
 */
export function sellerPlanBuyableListingWhere(host: string, maxUnits: bigint): SQL {
  return sql`e.status = 'active'
        AND ${notSellerRetestRequestSourceSql()}
        AND ${sellerHostResourceKeyWhere(sql`e.resource_key`, host)}
        AND e.network = ${BASE_CAIP2}
        AND lower(coalesce(e.price_asset, '')) = ${BASE_USDC_LOWER}
        AND (e.method IS NULL OR upper(e.method) = 'GET')
        AND e.pay_to ~ '^0x[0-9a-fA-F]{40}$'
        AND e.resource_url LIKE 'https://%'
        AND e.price_amount ~ '^[1-9][0-9]{0,17}$'
        AND (CASE WHEN e.price_amount ~ '^[1-9][0-9]{0,17}$' THEN e.price_amount::numeric END) <= ${maxUnits.toString()}::numeric`;
}

async function cheapestListing(db: Exec, host: string, maxUnits: bigint): Promise<Listing | null> {
  const row = rowsOf<Listing>(
    await db.execute(sql`
      SELECT e.resource_url, e.pay_to, e.price_amount
      FROM x402_endpoints e
      WHERE ${sellerPlanBuyableListingWhere(host, maxUnits)}
      ORDER BY (CASE WHEN e.price_amount ~ '^[1-9][0-9]{0,17}$' THEN e.price_amount::numeric END) ASC, e.resource_key ASC
      LIMIT 1
    `),
  )[0];
  return row ?? null;
}

/**
 * 枠の期限内の host ごとに、依頼を最大 1 件にする（2026-12-14 再監査 新1・新2）。
 * 依頼の id は host と枠の期間の終わり（seller_plan_grants.period_end）で決める。period_end を動かすのは、払って
 * 30 日延ばすとき（grantIfNeeded）だけで、updated_at など他の列が書き換わっても id は変わらない（2026-12-14 再監査）。
 * 申し込みの件数やメールの数に関係なく、枠の期間 1 回につき 1 回だけ買う（完了の印は台帳の sellerRequestId）。
 * 申し込みは、今の期間の始まり（period_end − 30 日）の 30 日前より後に来たものだけを数える。
 * 読むのは枠の期限内の host の申し込みだけ（他の host の申し込みが何件あっても取りこぼさない）。
 * 手書きの依頼（handList）に同じ host が申し込みの日以降にあれば、手で拾い済みとして足さない。
 */
export async function sellerPlanWaitlistRetestRequests(
  db: Exec,
  planHosts: ReadonlySet<string>,
  handList: readonly SellerRetestRequest[],
  maxUnits: bigint,
  completed: ReadonlySet<string> = new Set(),
): Promise<SellerRetestRequest[]> {
  if (planHosts.size === 0) return [];
  let rows: { host: string; period_key: string; ends_on: string; latest_on: string }[];
  try {
    rows = rowsOf(
      await db.execute(sql`
        SELECT g.host,
               (extract(epoch FROM g.period_end) * 1000)::bigint::text AS period_key,
               to_char(g.period_end AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS ends_on,
               to_char(max(w.created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS latest_on
        FROM seller_plan_grants g
        JOIN waitlist_entries w
          ON w.interest = 'seller_retest'
         AND split_part(w.note, chr(10), 1) = 'host=' || g.host
         AND w.created_at >= g.period_end - interval '60 days'
        WHERE g.period_end > now()
        GROUP BY g.host, g.period_end
        ORDER BY min(w.created_at) ASC
      `),
    );
  } catch (error) {
    if (isMissingSchemaError(error)) return [];
    throw error;
  }
  const out: SellerRetestRequest[] = [];
  for (const row of rows) {
    const host = row.host.toLowerCase();
    if (!planHosts.has(host)) continue;
    const id = `${SELLER_PLAN_WAITLIST_REQUEST_PREFIX}${host}:${row.period_key}`;
    if (completed.has(id)) continue;
    const handled = handList.some(
      (req) => req.sellerDomain.toLowerCase() === host && req.requestedOn.slice(0, 10) >= row.latest_on,
    );
    if (handled) continue;
    const listing = await cheapestListing(db, host, maxUnits);
    if (!listing) continue;
    out.push({
      id,
      requestedOn: row.latest_on,
      sellerDomain: host,
      url: listing.resource_url,
      method: "GET",
      network: BASE_CAIP2,
      payTo: listing.pay_to,
      expiresOn: row.ends_on,
      amountUnits: listing.price_amount,
      requestedBy: "seller",
    });
  }
  return out;
}
