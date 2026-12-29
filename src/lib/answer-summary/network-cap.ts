// ============================================================
// 網を名指しした問いで、その網の配達が 30 日の中に無い時、ALLOW を WARN に下げる（2026-12-30・旗の中。既定は切）。
// 入口: withNetworkCap、networkCapOn。
//
// 判定の値が変わるので、規則の版を上げる時に一緒に入れる。旗は VET402_NAMED_NETWORK_CAP=on。版の文の案は
// docs/handoffs/changes/2026-12-30-check-named-network.md。切の間も、条件は出さず do は ask_user（before-pay.ts）。
//   - 下げるのは ALLOW → WARN だけ。上げる道は無い。元の判定は listing_recommendation に残す。
//   - 出品の id だけの問いと、網の無い問いには効かない。
// ============================================================
import type { Recommendation } from "@/lib/decision/rules";
import type { NetworkScope } from "@/lib/decision/network-terms";
import type { ReasonExplanation } from "@/lib/decision/reason-explain";

export const NETWORK_NOT_DELIVERED = "network_not_delivered";
export const networkCapOn = (): boolean => process.env.VET402_NAMED_NETWORK_CAP === "on";

export const NETWORK_NOT_DELIVERED_REASON: ReasonExplanation = {
  code: NETWORK_NOT_DELIVERED,
  text: "vet402 has no delivered purchase on the network you named in the last 30 days. Its deliveries were on another network. listing_recommendation is the verdict on the record.",
  effect: "caps_at_warn",
  max_recommendation: "WARN",
  evidence_status: "none",
  evidence: [],
};

type Verdict = { recommendation: Recommendation | null; reason_codes: string[]; reasons: ReasonExplanation[] };

/** 渡された out は控えと共有しうるので、書き換えずに写す。 */
export function withNetworkCap<T extends Verdict>(out: T, scope: NetworkScope, namedNetwork: string | null | undefined): T & { listing_recommendation?: Recommendation | null } {
  if (!networkCapOn() || !namedNetwork || scope.other === null || scope.deliveredHere || out.recommendation !== "ALLOW") return out;
  return {
    ...out,
    recommendation: "WARN",
    listing_recommendation: "ALLOW",
    reason_codes: [...out.reason_codes, NETWORK_NOT_DELIVERED],
    reasons: [...out.reasons, NETWORK_NOT_DELIVERED_REASON],
  };
}
