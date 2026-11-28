// ============================================================
// 売り手の単位＝ホスト名（/sellers・2026-09-28）。
//
// census（l1-runner の censusHostOf / censusHostSql）と同じ規則: resource_key（host+path に
// 正規化済み）の最初の `/` の前を取り、末尾の `:ポート` を落として小文字にする。
// api.verigrace.com:4449 と :4450 は同じ売り手。
//
// l1-runner を頁から import しない理由（tests/sellers-no-payment-imports.test.ts が検査する）: 頁のバンドルに支払い経路（署名・鍵の読み込み）を
// 持ち込まないため。規則が 1 つであることは tests/sellers-fix-modes.test.ts が
// censusHostOf と突き合わせて固定する。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import { stripTrailingHostnameDot } from "@/lib/ids/canonical";
import { censusHostSql } from "@/lib/observatory/retest-sellers-sql";
import { escapeLike } from "@/lib/util/like";

/** census の censusHostOf と同じ規則（小文字・末尾の `:ポート` を落とす）。 */
export function sellerHostOf(host: string): string {
  return stripTrailingHostnameDot(host.toLowerCase().replace(/:[0-9]+$/, ""));
}

/** resource_key（host+path）から売り手のホスト名を出す。 */
export function sellerHostOfResourceKey(resourceKey: string): string {
  return sellerHostOf(resourceKey.split("/")[0] ?? "");
}

/** 同じ規則の SQL 式（census と同じ関数そのもの・retest-sellers-sql.ts）。 */
export const sellerHostSql = censusHostSql;

/**
 * resource_key への索引が効く前置絞りと census ホストの一致を組み合わせた WHERE 断片。
 * sellerHostSql(resourceKey) = host と同値（`:ポート` 付き resource_key を含む）。
 */
/** resource_key の btree 前置（lower なし）＋ census ホスト一致。カタログ正規化後の行向け。 */
export function sellerHostResourceKeyWhereIndexedPrefix(resourceKey: SQL, host: string): SQL {
  const h = host.toLowerCase();
  const escaped = escapeLike(h);
  const HOST_SQL = sellerHostSql(resourceKey);
  return sql`(
    (${resourceKey} = ${h} OR ${resourceKey} LIKE ${`${escaped}/%`} OR ${resourceKey} LIKE ${`${escaped}:%`})
    AND ${HOST_SQL} = ${h}::text
  )`;
}

export function sellerHostResourceKeyWhere(resourceKey: SQL, host: string): SQL {
  const h = host.toLowerCase();
  const escaped = escapeLike(h);
  const HOST_SQL = sellerHostSql(resourceKey);
  const rkLower = sql`lower(${resourceKey})`;
  return sql`(
    (${rkLower} = ${h} OR ${rkLower} LIKE ${`${escaped}/%`} OR ${rkLower} LIKE ${`${escaped}:%`})
    AND ${HOST_SQL} = ${h}::text
  )`;
}

/** 2026-11-29 以前の payTo 発見: census ホスト一致のみ（索引前置なし）。試験で新方式と比較する。 */
export function sellerHostResourceKeyWhereCensusOnly(resourceKey: SQL, host: string): SQL {
  return sql`${sellerHostSql(resourceKey)} = ${host.toLowerCase()}::text`;
}

/**
 * sellerHostResourceKeyWhere と同じ規則（JS・試験用）。カタログ外の resource_key 形の境界確認に使う。
 */
export function sellerHostResourceKeyMatches(resourceKey: string, host: string): boolean {
  const h = host.toLowerCase();
  const rk = resourceKey.toLowerCase();
  const prefixOk = rk === h || rk.startsWith(`${h}/`) || rk.startsWith(`${h}:`);
  return prefixOk && sellerHostOfResourceKey(resourceKey) === h;
}

export function sellerHostResourceKeyMatchesCensusOnly(resourceKey: string, host: string): boolean {
  return sellerHostOfResourceKey(resourceKey) === host.toLowerCase();
}

/**
 * URL の [host] として受け付ける形。DB に問い合わせる前に落とす（公開面は鍵なし）。
 * 小文字の英数字・`-`・`.` だけ、253 文字まで。ポートは受け付けない（売り手の単位に無い）。
 */
export function parseSellerHostParam(raw: string): string | null {
  let s: string;
  try {
    s = decodeURIComponent(raw);
  } catch {
    return null;
  }
  s = sellerHostOf(s.trim());
  if (s.length === 0 || s.length > 253) return null;
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(s)) return null;
  if (s.includes("..")) return null;
  return s;
}

/** Base の出品（カタログの代表 network が Base）。census の対象と同じ（e.network）。表記の正典は request-query.ts。 */
export { BASE_NETWORKS } from "@/lib/observatory/request-query";
