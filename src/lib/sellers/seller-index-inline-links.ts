// Pure link budgets for indexable seller hosts (no DB). Safe for client bundles via SellersViews.

/** 2026-12-01 LP cleanup: home no longer inlines per-host links (was slice(0, 8)). */
export const HOME_INDEXED_SELLERS_INLINE_LINKS = 8;
/** Inline indexable host links on /sellers before paired compensation (2026-11). */
export const SELLERS_INDEX_INDEXABLE_INLINE_LINKS_BEFORE_LP = 12;
/** /sellers intro keeps at least as many inline indexable links as home + sellers used to show. */
export const SELLERS_INDEX_INDEXABLE_INLINE_LINKS =
  SELLERS_INDEX_INDEXABLE_INLINE_LINKS_BEFORE_LP + HOME_INDEXED_SELLERS_INLINE_LINKS;

export function indexableSellerHostsForSellersIntro(hosts: readonly string[]): readonly string[] {
  return hosts.slice(0, SELLERS_INDEX_INDEXABLE_INLINE_LINKS);
}