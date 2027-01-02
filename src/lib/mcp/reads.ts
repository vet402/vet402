// ============================================================
// MCP の入口が DB から読むもの（2026-10-28・読むだけ。支払い・プローブ・外への通信をしない）。
//
//   readL1Purchases        1 出品の最新 5 件。列は attempted_at・network・status・tx_hash と、結果の http_status・delivered だけを名指しで読む
//                          （auth_nonce・payer・raw_*・購入の証拠の 2 列は SELECT に無い）
//   readHostExtras         1 ホストの出品（id・URL・network・status・source・last_seen）と、全出品から最新 5 件の購入
//   readFindUntested       ② の未検査出品（vet402 が一度も払っていない掲載）
// route は cached.ts の unstable_cache 越しに読み、pg テストはここの関数を直接呼ぶ。
// ============================================================
import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { explorerTxUrl } from "@/lib/observatory/chains";
import { PAID_ATTEMPT_STATUSES } from "@/lib/observatory/reader";
import { deliveredPredicate } from "@/lib/observatory/delivery";
import { sellerHostEqIndexed } from "@/lib/sellers/host";
import type { L1PurchaseOut } from "./schemas";
import {
  CapabilityTagsTableMissingError,
  capabilityTagsFromSql,
  isMissingCapabilityTagsTable,
  type FindAlternativesReadContext,
} from "@/lib/find/reads";
import { PAY_WITH_POOL_SIZE } from "@/lib/find/pool";
import { listedUseSql } from "@/lib/find/reads";
import { withFilledDescriptions } from "@/lib/discovery-api/description-fill";
import { protectRankingBlendEnabled } from "@/lib/protect/config";

export type Db = NonNullable<ReturnType<typeof getDb>>;

export const L1_PURCHASES_SHOWN = 5;
/** 1 ホストで読む出品の上限（応答の大きさと問い合わせを抑える）。 */
export const HOST_LISTINGS_MAX = 500;

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

const ISO = sql.raw(`'YYYY-MM-DD"T"HH24:MI:SS"Z"'`);
const PAID_LIST = sql.join(
  PAID_ATTEMPT_STATUSES.map((s) => sql`${s}`),
  sql`, `,
);
/** 届いた（delivery.ts deliveredPredicate("pu") と同じ述語）。 */
export const DELIVERED = sql.raw(deliveredPredicate("pu"));

function toPurchase(r: Record<string, unknown>): L1PurchaseOut {
  const network = str(r.network);
  const tx = str(r.tx_hash);
  return {
    attempted_at: String(r.attempted_at),
    network,
    status: String(r.status),
    tx_hash: tx,
    explorer_url: explorerTxUrl(network, tx),
  };
}

/** 応答の HTTP と届いたかは、答えの l1_purchases には写さない（summary と delivery.not_delivered が言う）。 */
export type L1PurchaseRead = L1PurchaseOut & { http_status?: number | null; delivered?: boolean };

/** 1 出品の最新 5 件（x402_l1_purchases の endpoint_idx を使う）。 */
export async function readL1Purchases(db: Db, endpointId: string): Promise<L1PurchaseRead[]> {
  const raw = await db.execute(sql`
    SELECT to_char(pu.attempted_at AT TIME ZONE 'utc', ${ISO}) AS attempted_at, pu.network, pu.status, pu.tx_hash,
           pu.http_status_paid AS http_status, coalesce((${DELIVERED}), false) AS delivered
    FROM x402_l1_purchases pu
    WHERE pu.endpoint_id = ${endpointId}::uuid
      AND ${sql.raw(publicPurchaseVisible("pu"))}
    ORDER BY pu.attempted_at DESC, pu.id DESC
    LIMIT ${L1_PURCHASES_SHOWN}`);
  return rowsOf(raw).map((r) => ({ ...toPurchase(r), http_status: r.http_status === null ? null : Number(r.http_status), delivered: r.delivered === true }));
}

export type HostListing = {
  endpointId: string;
  resourceUrl: string;
  method: string;
  network: string | null;
  status: string;
  source: string;
  lastSeenAt: string | null;
};

export type HostExtras = { fetchedAt: string; listings: HostListing[]; purchases: L1PurchaseOut[] };

/** host は parseSellerHostParam を通した値。売り手の単位は /sellers と同じ規則（sellerHostSql）。 */
export async function readHostExtras(db: Db, host: string): Promise<HostExtras> {
  const fetchedAt = new Date().toISOString();
  // `sellerHostSql(e.resource_key) = host` と同じ行を pattern 索引で絞る（2026-12-22 P1）。
  const HOST_EQ = sellerHostEqIndexed(sql`e.resource_key`, host);
  const listingsRaw = await db.execute(sql`
    SELECT e.id::text AS endpoint_id, e.resource_url, coalesce(e.method, 'GET') AS method, e.network, e.status, e.source,
           to_char(e.last_seen_at AT TIME ZONE 'utc', ${ISO}) AS last_seen_at
    FROM x402_endpoints e
    WHERE ${HOST_EQ}
    ORDER BY e.status = 'active' DESC, e.last_seen_at DESC NULLS LAST, e.id
    LIMIT ${HOST_LISTINGS_MAX}`);
  const purchasesRaw = await db.execute(sql`
    SELECT to_char(pu.attempted_at AT TIME ZONE 'utc', ${ISO}) AS attempted_at, pu.network, pu.status, pu.tx_hash
    FROM x402_l1_purchases pu
    WHERE pu.endpoint_id IN (SELECT e.id FROM x402_endpoints e WHERE ${HOST_EQ})
      AND ${sql.raw(publicPurchaseVisible("pu"))}
    ORDER BY pu.attempted_at DESC, pu.id DESC
    LIMIT ${L1_PURCHASES_SHOWN}`);
  return {
    fetchedAt,
    listings: rowsOf(listingsRaw).map((r) => ({
      endpointId: String(r.endpoint_id),
      resourceUrl: String(r.resource_url),
      method: String(r.method),
      network: str(r.network),
      status: String(r.status),
      source: String(r.source),
      lastSeenAt: str(r.last_seen_at),
    })),
    purchases: rowsOf(purchasesRaw).map(toPurchase),
  };
}

export type FoundListing = {
  observatoryId: string;
  url: string;
  description: string | null;
  priceAmount: string | null;
  priceAsset: string | null;
  payTo?: string | null;
  capabilityTags?: readonly string[] | null;
  network: string | null;
  delivered30d: number;
  paidAttempts30d: number;
  lastAttemptAt: string | null;
};

export const FIND_UNTESTED_MAX = 3;

function findHitsSql(like: string, pathRegex?: string, fxPairInUrl?: true) {
  // 用途の名指しなら path の式で読む（reads.ts findAlternativesSql と同じ）。
  const matches = pathRegex
    ? listedUseSql(pathRegex, fxPairInUrl)
    : sql`(e.resource_key ILIKE ${like} OR e.description ILIKE ${like})`;
  return sql`
    SELECT e.id, e.resource_url, e.description, e.price_amount, e.price_asset, e.pay_to, e.network
    FROM x402_endpoints e
    WHERE e.status = 'active' AND ${matches}`;
}

export function foundListingFromRow(r: Record<string, unknown>): FoundListing {
  return {
    observatoryId: String(r.id),
    url: String(r.resource_url),
    description: str(r.description),
    priceAmount: str(r.price_amount),
    priceAsset: str(r.price_asset),
    payTo: str(r.pay_to),
    capabilityTags: capabilityTagsFromSql(r.capability_tags),
    network: str(r.network),
    delivered30d: Number(r.delivered_30d ?? 0),
    paidAttempts30d: Number(r.paid_attempts_30d ?? 0),
    lastAttemptAt: str(r.last_attempt_at),
  };
}

export function findUntestedSql(like: string, pathRegex?: string, fxPairInUrl?: true) {
  const hits = findHitsSql(like, pathRegex, fxPairInUrl);
  return sql`
    WITH hits AS (${hits})
    SELECT h.id::text AS id, h.resource_url, left(h.description, 2000) AS description, h.price_amount, h.price_asset, h.pay_to, h.network,
           COALESCE((
             SELECT array_agg(t.use_bucket ORDER BY t.use_bucket)
             FROM x402_endpoint_capability_tags t
             WHERE t.endpoint_id = h.id
           ), '{}'::text[]) AS capability_tags
    FROM hits h
    WHERE NOT EXISTS (SELECT 1 FROM x402_l1_purchases pu WHERE pu.endpoint_id = h.id AND pu.status IN (${PAID_LIST}) AND ${sql.raw(publicPurchaseVisible("pu"))})
    ORDER BY h.id
    LIMIT ${pathRegex ? PAY_WITH_POOL_SIZE : FIND_UNTESTED_MAX}`;
}

function findUntestedSqlWithoutTags(like: string, pathRegex?: string, fxPairInUrl?: true) {
  const hits = findHitsSql(like, pathRegex, fxPairInUrl);
  return sql`
    WITH hits AS (${hits})
    SELECT h.id::text AS id, h.resource_url, left(h.description, 2000) AS description, h.price_amount, h.price_asset, h.pay_to, h.network
    FROM hits h
    WHERE NOT EXISTS (SELECT 1 FROM x402_l1_purchases pu WHERE pu.endpoint_id = h.id AND pu.status IN (${PAID_LIST}) AND ${sql.raw(publicPurchaseVisible("pu"))})
    ORDER BY h.id
    LIMIT ${pathRegex ? PAY_WITH_POOL_SIZE : FIND_UNTESTED_MAX}`;
}

/** vet402 が一度も払っていない掲載中の出品（id 順。最大 FIND_UNTESTED_MAX 件、用途の仕事は判定の前に PAY_WITH_POOL_SIZE 件まで）。 */
export async function readFindUntested(
  db: Db,
  like: string,
  ctx?: FindAlternativesReadContext,
): Promise<FoundListing[]> {
  const includeCapabilityTags = protectRankingBlendEnabled();
  try {
    const untestedRaw = await db.execute(includeCapabilityTags ? findUntestedSql(like, ctx?.pathRegex, ctx?.fxPairInUrl) : findUntestedSqlWithoutTags(like, ctx?.pathRegex, ctx?.fxPairInUrl));
    return await withFilledDescriptions(db, rowsOf(untestedRaw).map(foundListingFromRow));
  } catch (error) {
    if (!isMissingCapabilityTagsTable(error)) throw error;
    if (ctx?.requireCapabilityTagsTable) throw new CapabilityTagsTableMissingError();
    if (!includeCapabilityTags) throw error;
    const untestedRaw = await db.execute(findUntestedSqlWithoutTags(like, ctx?.pathRegex, ctx?.fxPairInUrl));
    return await withFilledDescriptions(db, rowsOf(untestedRaw).map(foundListingFromRow));
  }
}
