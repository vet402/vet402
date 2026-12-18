// ============================================================
// 公開カタログの「使える数」内訳（2026-12-18）。
//
// 大きな掲載総数だけを出さず、一時ホスト（POOLED_SUFFIXES のトンネル系）・
// L0 pass（払える 402）・vet402 が実際に届いた endpoint を同じ母集団で並べる。
// totalEndpoints / publishedPassActive / l1.endpointsDelivered の定義は変えない。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import { SITE_URL } from "@/lib/site-url";
import { glossaryHref } from "./metrics-glossary";
import { POOLED_SUFFIXES } from "./registered-domain";
import { censusHostSql } from "./retest-sellers-sql";

export type CatalogUsabilityFigure = {
  count: number | null;
  asOf: string;
  glossaryId: string;
  definitionUrl: string;
};

export type CatalogUsability = {
  /** 公開レジスタの totalEndpoints と同じ。 */
  totalOnRecord: number;
  /** ホストが POOLED_SUFFIXES（トンネル・動的 DNS）に載る endpoint の数。読めなかった世代では null（0 にしない）。 */
  onTemporaryHost: number | null;
  /** publishedPassActive と同じ（掲載中かつ L0 pass）。 */
  l0PassActive: number;
  /** l1.endpointsDelivered と同じ。 */
  endpointsDelivered: number;
  /** 4 つの内訳それぞれの取得時刻と定義へのリンク（state API・HTML）。 */
  figures: {
    totalOnRecord: CatalogUsabilityFigure;
    onTemporaryHost: CatalogUsabilityFigure;
    l0PassActive: CatalogUsabilityFigure;
    endpointsDelivered: CatalogUsabilityFigure;
  };
  /** 判定に使うサフィックス一覧（機械向け）。 */
  temporaryHostSuffixes: readonly string[];
};

const USABILITY_GLOSSARY: Record<keyof CatalogUsability["figures"], string> = {
  totalOnRecord: "totalEndpoints",
  onTemporaryHost: "catalog-onTemporaryHost",
  l0PassActive: "publishedPassActive",
  endpointsDelivered: "l1-endpointsDelivered",
};

function usabilityFigure(count: number | null, asOf: string, glossaryId: string): CatalogUsabilityFigure {
  return {
    count,
    asOf,
    glossaryId,
    definitionUrl: `${SITE_URL}${glossaryHref(glossaryId)}`,
  };
}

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

export function catalogUsabilityOf(
  input: {
    totalEndpoints: number;
    onTemporaryHost?: number;
    publishedPassActive: number;
    l1: { endpointsDelivered: number };
  },
  asOf: string,
): CatalogUsability {
  const totalOnRecord = input.totalEndpoints;
  const onTemporaryHost = typeof input.onTemporaryHost === "number" ? input.onTemporaryHost : null;
  const l0PassActive = input.publishedPassActive;
  const endpointsDelivered = input.l1.endpointsDelivered;
  const fig = (key: keyof CatalogUsability["figures"], count: number | null) =>
    usabilityFigure(count, asOf, USABILITY_GLOSSARY[key]);
  return {
    totalOnRecord,
    onTemporaryHost,
    l0PassActive,
    endpointsDelivered,
    figures: {
      totalOnRecord: fig("totalOnRecord", totalOnRecord),
      onTemporaryHost: fig("onTemporaryHost", onTemporaryHost),
      l0PassActive: fig("l0PassActive", l0PassActive),
      endpointsDelivered: fig("endpointsDelivered", endpointsDelivered),
    },
    temporaryHostSuffixes: CATALOG_TEMPORARY_HOST_SUFFIXES,
  };
}