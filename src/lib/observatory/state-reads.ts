/**
 * The aggregates GET /api/v1/observatory/state publishes (2026-11-08).
 *
 * Read through the same 5-minute shared data cache the HTML pages use, so a CDN
 * miss does not recompute every aggregate live (4.15 s on the first call vs
 * 0.05 s from the CDN, measured 2026-11-08). Outside the Next.js runtime (unit
 * tests call the route directly) there is no data cache and `unstable_cache`
 * throws its incrementalCache invariant. Only that error falls back to a live
 * read: a database error inside the cached read is rethrown as before.
 */
import {
  getChainScopeCached,
  getCoverageShareCached,
  getMeasurementAgeCached,
  getObservatoryStatsByChainCached,
  getObservatoryStatsCached,
} from "@/lib/observatory/cached-reads";
import { getChainScope, getCoverageShare, getObservatoryStats, getObservatoryStatsByChain } from "@/lib/observatory/reader";
import { catalogUsabilityOf, type CatalogUsability } from "@/lib/observatory/catalog-usability";
import { getMeasurementAge } from "@/lib/observatory/measurement-age";

/** unstable_cache が返した stats に catalogUsability が無いときだけ付ける（onTemporaryHost 欠落は 0 にしない）。 */
export function attachCatalogUsabilityIfMissing<
  S extends {
    totalEndpoints: number;
    publishedPassActive: number;
    l1: { endpointsDelivered: number };
    catalogUsability?: CatalogUsability;
    onTemporaryHost?: number;
  },
>(stats: S, asOf: string): S & { catalogUsability: CatalogUsability } {
  if (stats.catalogUsability != null) {
    return stats as S & { catalogUsability: CatalogUsability };
  }
  return {
    ...stats,
    catalogUsability: catalogUsabilityOf(
      {
        totalEndpoints: stats.totalEndpoints,
        onTemporaryHost: stats.onTemporaryHost,
        publishedPassActive: stats.publishedPassActive,
        l1: stats.l1,
      },
      asOf,
    ),
  };
}

export function isNoDataCacheError(error: unknown): boolean {
  return error instanceof Error && /incrementalCache missing/i.test(error.message);
}

export async function readStateAggregates() {
  try {
    const [statsRead, byChainRead, chainScope, coverageRead, measurementAgeRead] = await Promise.all([
      getObservatoryStatsCached(),
      getObservatoryStatsByChainCached(),
      getChainScopeCached(),
      getCoverageShareCached(),
      getMeasurementAgeCached(),
    ]);
    const { readAt: statsReadAt, ...stats } = statsRead;
    const { readAt: coverageReadAt, ...coverage } = coverageRead;
    const { readAt: measurementAgeReadAt, ...measurementAge } = measurementAgeRead;
    // The oldest of the cached reads, so the body never looks fresher than its numbers.
    const retrievedAt = [statsReadAt, coverageReadAt, measurementAgeReadAt, byChainRead.readAt].sort()[0]!;
    return {
      stats: attachCatalogUsabilityIfMissing(stats, retrievedAt),
      byChain: byChainRead.rows,
      chainScope,
      coverage,
      measurementAge,
      retrievedAt,
    };
  } catch (error) {
    if (!isNoDataCacheError(error)) throw error;
    const [stats, byChain, chainScope, coverage, measurementAge] = await Promise.all([
      getObservatoryStats(),
      getObservatoryStatsByChain(),
      getChainScope(),
      getCoverageShare(),
      getMeasurementAge(),
    ]);
    const retrievedAt = new Date().toISOString();
    const { catalogUsability: _cachedShapeOnly, ...statsLive } = stats;
    return {
      stats: attachCatalogUsabilityIfMissing(statsLive, retrievedAt),
      byChain,
      chainScope,
      coverage,
      measurementAge,
      retrievedAt,
    };
  }
}
