// ============================================================
// 公開の state 文書と同じ共有の読み（5 分）から l1.settled を読む。homeDescription は homeBodyForSettledCount に渡す。
// 入口: settledFromPublicState, readProductionSettledPurchases, homeDescription。
// 注意: 自分のサイトへ HTTP で読みに行かない。
// ============================================================
import { cache } from "react";
import { homeBodyForSettledCount } from "@/lib/og/home-copy";
import { getObservatoryStatsCached } from "@/lib/observatory/cached-reads";
import { validateL1SettledTwoTier } from "@/lib/observatory/settled-two-tier";

export function settledFromPublicState(body: unknown): number | null {
  if (!body || typeof body !== "object") return null;
  const l1 = (body as { l1?: { settled?: unknown } }).l1;
  const n = l1?.settled;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/**
 * The settled-purchase count of the public state document, from the same shared 5-minute read the
 * state route publishes it from. No HTTP request to this site (2026-12-21: this read used to fetch
 * the state document on every page render).
 */
export const readProductionSettledPurchases = cache(async (): Promise<number | null> => {
  try {
    const stats = await getObservatoryStatsCached();
    // The state route answers 503 when the two tiers do not add up. Say no count then, as before.
    return validateL1SettledTwoTier(stats.l1).ok ? settledFromPublicState(stats) : null;
  } catch {
    return null;
  }
});

export async function homeDescription(): Promise<string> {
  return homeBodyForSettledCount(await readProductionSettledPurchases());
}
