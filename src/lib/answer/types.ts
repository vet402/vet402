// ============================================================
// 一つの判定の源（D2 設計書 §2.2）の型。S4（2026-12-10）で入れるのは層・理由の落ち方・ConsistentVerdict だけ。
// 出品の組（ListingSet）と answer() は S2 で足す。判定の規則（rules.ts）と recommendation・reason_codes は変えない。
// ============================================================
import type { DecisionResult } from "@/lib/decision/decide";
import type { ReasonExplanation } from "@/lib/decision/reason-explain";

export type LayerState = "pass" | "fail" | "stale" | "unverified" | "not_applicable";
export type LayerName = "l0" | "l1" | "l2" | "terms";
export const LAYER_NAMES: readonly LayerName[] = ["l0", "l1", "l2", "terms"];

export type Layer = {
  state: LayerState;
  /** その状態を決めた理由コード（並びは reason_codes のまま）。L0 は facts.l0.status から決めたとき空。 */
  decided_by: string[];
  observed_at: string | null;
};
export type Layers = Record<LayerName, Layer>;

/** 理由の文を作った、記録された落ち方。recorded=false は記録に原因が無い（古い行）。 */
export type Cause = { layer: LayerName; code: string; recorded: boolean };
export type Reason = ReasonExplanation & { cause: Cause | null };

/** 判定が答える出品（S2 の ListingRef の手前。いまは buildDecision の subject から作る）。 */
export type VerdictListing = { observatory_id: string; canonical_url: string; method: string };

declare const consistent: unique symbol;
export type ConsistentVerdict = {
  /** judge() だけが作れる（present はこの型しか受けない）。 */
  readonly [consistent]: true;
  listing: VerdictListing;
  /** buildDecision の出力そのまま（recommendation・reason_codes は書き換えない）。 */
  decision: DecisionResult;
  reasons: Reason[];
  layers: Layers;
  as_of: string;
  answer_version: string;
};
