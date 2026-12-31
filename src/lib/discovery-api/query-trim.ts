const SEARCH_QUERY_MAX = 80;

/** Cut at a word boundary (last whitespace) within max; hard-cut if none. */
export function truncateDiscoverySearchQuery(raw: string, max: number = SEARCH_QUERY_MAX): { query: string; trimmed: boolean } {
  const trimmed = raw.trim();
  if (trimmed.length <= max) return { query: trimmed, trimmed: false };
  const prefix = trimmed.slice(0, max);
  const lastSpace = Math.max(prefix.lastIndexOf(" "), prefix.lastIndexOf("\t"), prefix.lastIndexOf("\n"));
  const cut = lastSpace > 0 ? prefix.slice(0, lastSpace) : prefix;
  const query = cut.trim();
  return { query: query.length >= 3 ? query : prefix.trimEnd(), trimmed: true };
}