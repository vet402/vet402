// ============================================================
// 網を名指しした問いで、その網の配達が 30 日の中に無い時、ALLOW を WARN に下げる（規則 2026-12-30.2）。
// 入口: withNetworkCap。
//
// 効くかどうかは、その判定を計算した時刻（scoredAt）で決める。答えに刻む rules_version と同じ時刻なので、
// 発効の前に作って控えから返す答えは、前の版の言葉のまま。
//   - 下げるのは ALLOW → WARN だけ。上げる道は無い。元の判定は listing_recommendation に残す。
//   - 別の網に配達がある時だけ効く。網ごとの購入が読めなかった答え（前の形で保存した判定）は、無いと言えないので下げない。
//     出品の id だけの問いと、網の無い問いには効かない。
// ============================================================
import type { Recommendation } from "@/lib/decision/rules";
import type { NetworkScope } from "@/lib/decision/network-terms";
import type { ReasonExplanation } from "@/lib/decision/reason-explain";
import { REASON_TEXT } from "@/lib/decision/reason-text";
import { NAMED_NETWORK_RULES_ROW } from "@/lib/decision/rules-version";
import { canonicalNetworkId } from "@/lib/observatory/chains";

export const NETWORK_NOT_DELIVERED = "network_not_delivered";

export const NETWORK_NOT_DELIVERED_REASON: ReasonExplanation = {
  code: NETWORK_NOT_DELIVERED,
  text: REASON_TEXT[NETWORK_NOT_DELIVERED]!,
  effect: "caps_at_warn",
  max_recommendation: "WARN",
  evidence_status: "none",
  evidence: [],
};

type Verdict = { recommendation: Recommendation | null; reason_codes: string[]; reasons: ReasonExplanation[] };

/** 名指しの網で届いたが、その受取先を今の 402 が名指していない時の文（規則 2027-01-05.1）。符号は同じ。 */
const RECIPIENT_NOT_LISTED_REASON: ReasonExplanation = {
  ...NETWORK_NOT_DELIVERED_REASON,
  text: "vet402's last delivered purchase on the network you named went to a recipient the listed 402 no longer names there.",
};

/** 渡された out は控えと共有しうるので、書き換えずに写す。scoredAt は判定を計算した時刻。 */
export function withNetworkCap<T extends Verdict>(out: T, scope: NetworkScope, namedNetwork: string | null | undefined, scoredAt: string): T & { listing_recommendation?: Recommendation | null } {
  if (Date.parse(scoredAt) < Date.parse(NAMED_NETWORK_RULES_ROW.effectiveAtUtc) || !namedNetwork || scope.other === null || scope.deliveredHere !== false || out.recommendation !== "ALLOW") return out;
  return {
    ...out,
    recommendation: "WARN",
    listing_recommendation: "ALLOW",
    reason_codes: [...out.reason_codes, NETWORK_NOT_DELIVERED],
    reasons: [...out.reasons, scope.other.network === canonicalNetworkId(namedNetwork) ? RECIPIENT_NOT_LISTED_REASON : NETWORK_NOT_DELIVERED_REASON],
  };
}
