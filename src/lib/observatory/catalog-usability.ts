// ============================================================
// 公開カタログの「使える数」内訳（2026-12-18）。
//
// 大きな掲載総数だけを出さず、一時ホスト（POOLED_SUFFIXES のトンネル系）・
// L0 pass（払える 402）・vet402 が実際に届いた endpoint を同じ母集団で並べる。
// totalEndpoints / publishedPassActive / l1.endpointsDelivered の定義は変えない。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import { POOLED_SUFFIXES } from "./registered-domain";
import { censusHostSql } from "./retest-sellers-sql";

export type CatalogUsability = {
  /** 公開レジスタの totalEndpoints と同じ。 */
  totalOnRecord: number;
  /** ホストが POOLED_SUFFIXES（トンネル・動的 DNS）に載る endpoint の数。 */
  onTemporaryHost: number;
  /** publishedPassActive と同じ（掲載中かつ L0 pass）。 */
  l0PassActive: number;
  /** l1.endpointsDelivered と同じ。 */
  endpointsDelivered: number;
};

/** 判定に使うサフィックス一覧（公開 JSON の `temporaryHostSuffixes`）。 */
export const CATALOG_TEMPORARY_HOST_SUFFIXES: readonly string[] = POOLED_SUFFIXES;

export function hostOnTemporaryTunnelHost(host: string): boolean {
  const h = host.toLowerCase().replace(/:[0-9]+$/, "").replace(/\.+$/, "");
  if (h === "") return false;
  for (const suffix of POOLED_SUFFIXES) {
    if (h === suffix || h.endsWith(`.${suffix}`)) return true;
  }
  return false;
}

/** resource_key から取ったホスト名式が一時ホストか（getObservatoryStats の CTE と同じ）。 */
export function temporaryTunnelHostPredicate(hostExpr: SQL): SQL {
  const parts = POOLED_SUFFIXES.map(
    (suffix) => sql`(${hostExpr} = ${suffix} OR ${hostExpr} LIKE ${`%.${suffix}`})`,
  );
  return sql`(${sql.join(parts, sql` OR `)})`;
}

export function catalogUsabilityOf(input: {
  totalEndpoints: number;
  onTemporaryHost: number;
  publishedPassActive: number;
  l1: { endpointsDelivered: number };
}): CatalogUsability {
  return {
    totalOnRecord: input.totalEndpoints,
    onTemporaryHost: input.onTemporaryHost,
    l0PassActive: input.publishedPassActive,
    endpointsDelivered: input.l1.endpointsDelivered,
  };
}