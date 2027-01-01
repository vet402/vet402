// ============================================================
// 同じ payee_id で、同じ網・額・資産・payTo を分け合い resource_id だけ違う active 掲載があるか。
// あるときは endpoint_id への外部決済件数を「この URL の支払い」と言えない（索引の帰属）。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import { toCaip2 } from "@/lib/observatory/chains";
import { rowsOf } from "@/lib/settlements/upsert";
import { logServerErrorSafe } from "@/lib/util/log-safe";

type DbExec = { execute: (query: SQL) => Promise<unknown> };

/** 兄弟行の走査上限。届いても一致が無いとき、これ以上読んだら共有か分からない（件数を出さない）。 */
export const SHARED_LISTING_SIBLING_SCAN_CAP = 500;

export function normalizeListingNetwork(network: string | null | undefined): string | null {
  if (!network) return null;
  return toCaip2(network) ?? network;
}

/** 二つの掲載行の網が同じか（base と eip155:8453 は同じ）。 */
export function listingNetworksEquivalent(a: string | null, b: string | null): boolean {
  const na = normalizeListingNetwork(a);
  const nb = normalizeListingNetwork(b);
  if (!na || !nb) return false;
  return na === nb;
}

function siblingMatchSql(mainAlias: string, sibAlias: string): SQL {
  return sql`
    ${sql.raw(sibAlias)}.payee_id = ${sql.raw(mainAlias)}.payee_id
    AND ${sql.raw(sibAlias)}.status = 'active'
    AND ${sql.raw(sibAlias)}.id <> ${sql.raw(mainAlias)}.id
    AND ${sql.raw(mainAlias)}.resource_id IS NOT NULL
    AND ${sql.raw(sibAlias)}.resource_id IS NOT NULL
    AND ${sql.raw(sibAlias)}.resource_id <> ${sql.raw(mainAlias)}.resource_id
    AND ${sql.raw(mainAlias)}.price_amount IS NOT NULL
    AND ${sql.raw(sibAlias)}.price_amount IS NOT DISTINCT FROM ${sql.raw(mainAlias)}.price_amount
    AND ${sql.raw(mainAlias)}.price_asset IS NOT NULL
    AND ${sql.raw(sibAlias)}.price_asset IS NOT NULL
    AND (
      (${sql.raw(mainAlias)}.network IN ('base', 'eip155:8453') AND ${sql.raw(sibAlias)}.network IN ('base', 'eip155:8453'))
      OR ${sql.raw(sibAlias)}.network IS NOT DISTINCT FROM ${sql.raw(mainAlias)}.network
    )
    AND (
      CASE WHEN ${sql.raw(mainAlias)}.network IN ('base', 'eip155:8453')
          OR ${sql.raw(mainAlias)}.network LIKE 'eip155:%'
        THEN lower(${sql.raw(sibAlias)}.price_asset) = lower(${sql.raw(mainAlias)}.price_asset)
        ELSE ${sql.raw(sibAlias)}.price_asset IS NOT DISTINCT FROM ${sql.raw(mainAlias)}.price_asset
      END
    )
  `;
}

export type SharedListingPayeeRead = boolean | null;

/** matched: 兄弟あり。capped: 上限まで走査して一致なし。 */
export function sharedListingPayeeFromScan(matched: boolean, capped: boolean): SharedListingPayeeRead {
  if (matched) return true;
  if (capped) return null;
  return false;
}

type ScanRow = { found: boolean; comparable: boolean | null; matched: boolean; capped: boolean };

/**
 * 同じ受取先の兄弟を上限まで読む。等号で引く（IS NOT DISTINCT FROM は payee_id の索引を使えない）。
 * 1 つの受取先に数万件の掲載があるので、上限を外さない。
 */
export function siblingScanSql(endpointUuid: string, cap: number): SQL {
  return sql`SELECT s.* FROM x402_endpoints m JOIN x402_endpoints s ON s.payee_id = m.payee_id
        WHERE m.id = ${endpointUuid}::uuid AND s.status = 'active' AND s.id <> m.id
        LIMIT ${cap}`;
}

/** 同じ payTo と価格を分け合う別 URL の active 掲載があるか。null は分からない（件数を出さない側に倒す）。 */
export async function sharedListingPayeeForEndpoint(db: DbExec, endpointUuid: string): Promise<SharedListingPayeeRead> {
  const cap = SHARED_LISTING_SIBLING_SCAN_CAP + 1;
  const r = rowsOf<ScanRow>(
    await db.execute(sql`
      WITH m AS (SELECT e.* FROM x402_endpoints e WHERE e.id = ${endpointUuid}::uuid),
      sibs AS (${siblingScanSql(endpointUuid, cap)})
      SELECT
        EXISTS (SELECT 1 FROM m) AS found,
        (SELECT payee_id IS NOT NULL AND price_amount IS NOT NULL FROM m) AS comparable,
        EXISTS (SELECT 1 FROM sibs s, m WHERE ${siblingMatchSql("m", "s")}) AS matched,
        (SELECT count(*)::int >= ${cap} FROM sibs) AS capped
    `),
  )[0];
  if (!r?.found) return null;
  // 受取先か価格の無い掲載は、ほかの掲載と同額になりようがない（索引も額で付けない）
  if (r.comparable !== true) return false;
  return sharedListingPayeeFromScan(Boolean(r.matched), Boolean(r.capped));
}

/** 読めない時は「分からない」。件数を出さず、答えは返す。 */
export async function readSharedListingPayee(db: DbExec, endpointUuid: string): Promise<SharedListingPayeeRead> {
  try {
    return await sharedListingPayeeForEndpoint(db, endpointUuid);
  } catch (e: unknown) {
    logServerErrorSafe("decision.shared_listing_payee", e);
    return null;
  }
}

/** 公開で「この掲載だけの外部決済件数」を出してよいか。 */
export function perListingSettlementReadable(shared: SharedListingPayeeRead): boolean {
  return shared === false;
}

/** DecisionResult の印を読む。キーが無ければ共有でない（decide は共有・不明の時だけ付ける）。 */
export function sharedListingPayeeOf(d: { shared_listing_payee?: SharedListingPayeeRead }): SharedListingPayeeRead {
  return "shared_listing_payee" in d ? (d.shared_listing_payee ?? null) : false;
}
