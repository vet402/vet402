// 用途の語ごとに find の SQL を 1 回打ち、observatory id で足す。
// 文の順位は呼び出し側の rankFindAlternatives（仕事への合い方、Wilson 下限、最大 3）。
import type { FindAlternativesReadContext, FindListing } from "@/lib/find/reads";
import { FIND_POOL_SIZE } from "@/lib/find/rank";

/** Wider SQL pool when P1-4 blend ranking or discovery filters run after the read. */
export const FIND_DISCOVERY_FILTER_POOL_SIZE = 100;
import { searchLikePattern } from "@/lib/observatory/reader";

export function likesOfTerms(terms: string[]): string[] {
  const likes: string[] = [];
  for (const term of terms) {
    const like = searchLikePattern(term);
    if (like) likes.push(like);
  }
  return likes;
}

export async function listingsForLikes(
  likes: string[],
  findAlternatives: (
    like: string,
    limit: number,
    ctx?: FindAlternativesReadContext,
  ) => Promise<{ fetchedAt: string; listings: FindListing[] }>,
  ctx?: FindAlternativesReadContext,
): Promise<{ fetchedAt: string; listings: FindListing[] }> {
  if (likes.length === 0) return { fetchedAt: new Date().toISOString(), listings: [] };
  const poolLimit =
    ctx?.discoveryFilterActive || ctx?.includeCapabilityTags
      ? FIND_DISCOVERY_FILTER_POOL_SIZE
      : FIND_POOL_SIZE;
  const found = await Promise.all(likes.map((like) => findAlternatives(like, poolLimit, ctx)));
  const byId = new Map<string, FindListing>();
  for (const batch of found) {
    for (const row of batch.listings) {
      if (!byId.has(row.observatoryId)) byId.set(row.observatoryId, row);
    }
  }
  const fetchedAt = found.reduce((max, batch) => (batch.fetchedAt > max ? batch.fetchedAt : max), found[0]!.fetchedAt);
  return { fetchedAt, listings: [...byId.values()] };
}
