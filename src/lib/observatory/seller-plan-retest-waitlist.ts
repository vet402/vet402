// ============================================================
// 売り手枠のある host への、フォームの測り直しの申し込み（waitlist_entries の seller_retest）を、
// 売り手依頼のレーン（l1-runner の seller_request_lane）の依頼に変える（2026-12-14 監査 中4）。
// 入口: sellerPlanWaitlistRetestRequests。呼び手: l1-runner。
// 注意: 枠の期限内の host だけ。買うのは目録の Base・USDC・GET・1 回の上限以内の一番安い listing を 1 回だけ。
// 並びは pendingSellerRetestRequests が枠の host を先にする。1 回の上限（SELLER_RETEST_MAX_PER_RUN）は変えない。
// 枠の無い host の申し込みは今までどおり手で SELLER_RETEST_REQUESTS に足す（ここでは買わない）。
// ============================================================
import { sql, type SQL } from "drizzle-orm";

import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { sellerHostResourceKeyWhere } from "@/lib/sellers/host";
import { hostFromWaitlistNote } from "@/lib/waitlist/input";

import { notSellerRetestRequestSourceSql, type SellerRetestRequest } from "./seller-retest-requests";

type Exec = { execute(q: SQL): Promise<unknown> };

const BASE_CAIP2 = "eip155:8453";
const BASE_USDC_LOWER = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
/** 1 回の実行で読む申し込みの上限（古い順）。 */
const WAITLIST_SCAN_LIMIT = 500;

export const SELLER_PLAN_WAITLIST_REQUEST_PREFIX = "plan-waitlist:";

function rowsOf<T>(raw: unknown): T[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];
}

type Listing = { resource_url: string; pay_to: string; price_amount: string };

async function cheapestListing(db: Exec, host: string, maxUnits: bigint): Promise<Listing | null> {
  const row = rowsOf<Listing>(
    await db.execute(sql`
      SELECT e.resource_url, e.pay_to, e.price_amount
      FROM x402_endpoints e
      WHERE e.status = 'active'
        AND ${notSellerRetestRequestSourceSql()}
        AND ${sellerHostResourceKeyWhere(sql`e.resource_key`, host)}
        AND e.network = ${BASE_CAIP2}
        AND lower(coalesce(e.price_asset, '')) = ${BASE_USDC_LOWER}
        AND (e.method IS NULL OR upper(e.method) = 'GET')
        AND e.pay_to ~ '^0x[0-9a-fA-F]{40}$'
        AND e.resource_url LIKE 'https://%'
        AND e.price_amount ~ '^[1-9][0-9]{0,17}$'
        AND (CASE WHEN e.price_amount ~ '^[1-9][0-9]{0,17}$' THEN e.price_amount::numeric END) <= ${maxUnits.toString()}::numeric
      ORDER BY (CASE WHEN e.price_amount ~ '^[1-9][0-9]{0,17}$' THEN e.price_amount::numeric END) ASC, e.resource_key ASC
      LIMIT 1
    `),
  )[0];
  return row ?? null;
}

/**
 * 枠の期限内の host への申し込みを、依頼の形にする。手書きの依頼（handList）に同じ host の依頼が
 * 申し込みの日以降にあるものは、手で拾い済みとして足さない（同じ申し込みで 2 回買わない）。
 */
export async function sellerPlanWaitlistRetestRequests(
  db: Exec,
  planHosts: ReadonlySet<string>,
  handList: readonly SellerRetestRequest[],
  maxUnits: bigint,
): Promise<SellerRetestRequest[]> {
  if (planHosts.size === 0) return [];
  let entries: { id: string; note: string | null; created_on: string }[];
  let grants: { host: string; ends_on: string }[];
  try {
    entries = rowsOf(
      await db.execute(sql`
        SELECT w.id::text AS id, w.note, to_char(w.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS created_on
        FROM waitlist_entries w
        WHERE w.interest = 'seller_retest' AND w.note LIKE 'host=%'
        ORDER BY w.created_at ASC
        LIMIT ${WAITLIST_SCAN_LIMIT}
      `),
    );
    grants = rowsOf(
      await db.execute(sql`
        SELECT host, to_char(period_end AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS ends_on
        FROM seller_plan_grants WHERE period_end > now()
      `),
    );
  } catch (error) {
    if (isMissingSchemaError(error)) return [];
    throw error;
  }
  const endsOn = new Map(grants.map((g) => [g.host.toLowerCase(), g.ends_on]));
  const out: SellerRetestRequest[] = [];
  const listingOf = new Map<string, Listing | null>();
  for (const entry of entries) {
    const host = hostFromWaitlistNote(entry.note);
    if (!host || !planHosts.has(host) || !endsOn.has(host)) continue;
    const handled = handList.some(
      (req) => req.sellerDomain.toLowerCase() === host && req.requestedOn.slice(0, 10) >= entry.created_on,
    );
    if (handled) continue;
    if (!listingOf.has(host)) listingOf.set(host, await cheapestListing(db, host, maxUnits));
    const listing = listingOf.get(host);
    if (!listing) continue;
    out.push({
      id: `${SELLER_PLAN_WAITLIST_REQUEST_PREFIX}${entry.id}`,
      requestedOn: entry.created_on,
      sellerDomain: host,
      url: listing.resource_url,
      method: "GET",
      network: BASE_CAIP2,
      payTo: listing.pay_to,
      expiresOn: endsOn.get(host)!,
      amountUnits: listing.price_amount,
      requestedBy: "seller",
    });
  }
  return out;
}
