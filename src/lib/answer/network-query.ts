// ============================================================
// check / resolve / resource decision の任意 network クエリ（D2 §2.3.1・§8）。
// ============================================================
import { usageChainOf } from "@/lib/api/decision-usage";
import type { PrimaryPickOpts } from "./pick";

export function parseListingNetworkQuery(
  raw: string | null,
): { ok: true; pickOpts: PrimaryPickOpts } | { ok: false; error: "invalid_network" } {
  if (raw === null || raw.trim() === "") return { ok: true, pickOpts: {} };
  const chain = usageChainOf(raw);
  if (!chain) return { ok: false, error: "invalid_network" };
  return { ok: true, pickOpts: { network: chain } };
}