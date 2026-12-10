// ============================================================
// カードの層の帯（L0/L1/L2）。2026-12-10（D2 S4）から src/lib/answer/layers.ts の表で決める。
// 以前はここで理由コードの文字列を並び順に読み、`includes("fail")` で推し量っていた（D13〜D15）。
//   l1_stale だけ → stale（以前は FAIL）
//   [l1_delivered, l1_paid_not_delivered] → fail（以前は pass）
//   [l1_stale, l1_latest_failed] → fail
// ============================================================
import type { L0Verdict } from "@/components/site/Figures";
import { layersOf, type LayerReasonInput } from "@/lib/answer/layers";
import type { LayerState } from "@/lib/answer/types";

/** Layer strip verdict. L1 stale (l1_stale) is old evidence, not a delivery failure. */
export type LayerVerdict = L0Verdict | "stale";

function toVerdict(state: LayerState): LayerVerdict {
  // 宣言の無い L2（not_applicable）は帯では測っていない印のまま（以前と同じ表示）。
  return state === "not_applicable" ? "unverified" : state;
}

export function layerVerdictsFromCheck(input: {
  reason_codes: readonly string[];
  l0_status: string | null;
  /** あれば効き目（sets_block / caps_at_warn）も使う。無ければ理由コードの表の効き目。 */
  reasons?: readonly LayerReasonInput[] | null;
}): { l0: LayerVerdict; l1: LayerVerdict; l2: LayerVerdict } {
  const byCode = new Map((input.reasons ?? []).map((r) => [r.code, r]));
  const reasons = input.reason_codes.map((code) => byCode.get(code) ?? { code });
  const layers = layersOf(reasons, { l0Status: input.l0_status });
  return { l0: toVerdict(layers.l0.state), l1: toVerdict(layers.l1.state), l2: toVerdict(layers.l2.state) };
}
