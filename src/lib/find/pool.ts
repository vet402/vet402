// 用途の語ごとに find の SQL を 1 回打ち、observatory id で足す。
// 順位は呼び出し側の rankFindAlternatives（Wilson 下限・配達率 80%・最大 3）のまま。
import type { FindListing } from "@/lib/find/reads";
import { FIND_POOL_SIZE } from "@/lib/find/rank";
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
  findAlternatives: (like: string, limit: number) => Promise<{ fetchedAt: string; listings: FindListing[] }>,
): Promise<{ fetchedAt: string; listings: FindListing[] }> {
  if (likes.length === 0) return { fetchedAt: new Date().toISOString(), listings: [] };
  const found = await Promise.all(likes.map((like) => findAlternatives(like, FIND_POOL_SIZE)));
  const byId = new Map<string, FindListing>();
  for (const batch of found) {
    for (const row of batch.listings) {
      if (!byId.has(row.observatoryId)) byId.set(row.observatoryId, row);
    }
  }
  const fetchedAt = found.reduce((max, batch) => (batch.fetchedAt > max ? batch.fetchedAt : max), found[0]!.fetchedAt);
  return { fetchedAt, listings: [...byId.values()] };
}
