// ============================================================
// check / resolve / resource decision の任意 network クエリ（D2 §2.3.1・§8）。
// ============================================================
import { usageChainOf } from "@/lib/api/decision-usage";
import { isKnownNetworkFilterInput } from "@/lib/observatory/chains";
import type { PrimaryPickOpts } from "./pick";

/**
 * 空は「網を名乗らない」（SDK 既定の Base を先にする問い）。
 * 名乗った値は、観測所が知っている鎖に正規化できるときだけ通す。
 * `foo` のように正規化できない文字列は、別の出品の判定へ落とさない。
 */
export function parseListingNetworkQuery(
  raw: string | null,
): { ok: true; pickOpts: PrimaryPickOpts } | { ok: false; error: "invalid_network" } {
  if (raw === null || raw.trim() === "") return { ok: true, pickOpts: {} };
  const chain = usageChainOf(raw);
  if (!chain || !isKnownNetworkFilterInput(chain)) return { ok: false, error: "invalid_network" };
  return { ok: true, pickOpts: { network: chain } };
}