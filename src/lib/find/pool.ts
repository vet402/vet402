// 用途の語ごとに find の SQL を 1 回打ち、observatory id で足す。
// 文の順位は呼び出し側の rankFindAlternatives（仕事への合い方、Wilson 下限、最大 3）。
import type { FindAlternativesReadContext, FindListing } from "@/lib/find/reads";
import { FIND_POOL_SIZE } from "@/lib/find/rank";
import type { ParsedJob } from "@/lib/find/terms";
import { likeTokenOfUse, pathRegexOfUse } from "@/lib/find/topics";
import { searchLikePattern } from "@/lib/observatory/reader";

/** Wider SQL pool when P1-4 blend ranking or discovery filters run after the read. */
export const FIND_DISCOVERY_FILTER_POOL_SIZE = 100;
/**
 * pay_network と pay_asset を渡したときの、用途の語ごとの候補の上限（2026-12-22 点検 M1）。
 * 100 では本番の search で払える 95 件のうち 42 件が 101 位以下で照合されなかった。
 * 本番の実測（2026-12-22）: 足切りを越えた候補が一番多い語は search の 239 件。上限 500 の読みは 31ms、
 * その 239 件の照合（payWithSql・主キーの索引）は 40ms。公開の文書と PAY_WITH_RULE にこの数を書く。
 */
export const PAY_WITH_POOL_SIZE = 500;

/**
 * 仕事から、SQL を何回どの式で打つかを決める。
 * 要る用途があれば、その1つ目の path の式で1回だけ読む。要る用途には全部合う出品しか返らないので、これで足りる。
 * 無ければ今までどおり、用途の語ごとに1回。
 */
export function readPlanOfJob(job: Pick<ParsedJob, "terms" | "uses">): { likes: string[]; pathRegex?: string; fxPairInUrl?: true } {
  const use = job.uses.find((u) => u.required);
  const terms = use ? [likeTokenOfUse(use.key)] : job.terms;
  const likes = terms.map((term) => searchLikePattern(term)).filter((like): like is string => like !== null);
  const pathRegex = use ? pathRegexOfUse(use.key) : null;
  if (!pathRegex) return { likes };
  return use?.key === "exchange rate" ? { likes, pathRegex, fxPairInUrl: true } : { likes, pathRegex };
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
  const poolLimit = ctx?.payWithActive || ctx?.pathRegex || ctx?.termsFilterActive
    ? PAY_WITH_POOL_SIZE
    : ctx?.discoveryFilterActive || ctx?.includeCapabilityTags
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
