// ============================================================
// /commitments の基準（数える前に公開する約束）の正典と、その指紋（2026-12-07）。
//
// NEAR の作品（しきい値を数える前にチェーンに置く）を本体へ入れたもの。
// この正典を RFC 8785（JCS）で正規化した JSON の sha256 を、日次の Base の錨定の
// calldata の末尾に `:commitments:<sha256>` として刻む（scripts/anchor-base.mjs）。
// 後から基準を書き換えると指紋が変わり、刻まれた過去の指紋と合わなくなる。
//
// 基準を変えるとき: COMMITMENTS_CANON を直し、COMMITMENTS_HISTORY の末尾に新しい指紋と
// 公開日（UTC）を足す。過去の行は消さない（tests/commitments-anchor.test.ts が両方を確かめる）。
// 環境変数で入る金額（AGG_TIER_* などの今の値）はこの正典に入れない。入れるのは名前・意味・
// 既定値・上限だけで、値そのものは /commitments/aggregator-tier が描画時に読む。
// ============================================================
import { createHash } from "node:crypto";
import { jcsSerialize } from "@/lib/signing/jcs";
import { DAILY_BUDGET_USD } from "@/lib/observatory/budget";
import {
  AGG_TIER_TOP_N_DEFAULT,
  L1_AGG_DAILY_CAP_USDC_DEFAULT,
  L1_AGG_MAX_PRICE_PER_CALL_USDC_DEFAULT,
  L1_AGG_TARGET_INTERVAL_H_DEFAULT,
} from "@/lib/observatory/agg-tier-config";

export type CommitmentDocument = {
  readonly path: string;
  readonly title: string;
  readonly summary: string;
  readonly published: string;
};

export type AggTierSettingCanon = {
  readonly name: string;
  readonly meaning: string;
  readonly unit: string;
  readonly default: number;
};

export const COMMITMENT_DOCUMENTS: readonly CommitmentDocument[] = [
  {
    path: "/commitments/aggregator-tier",
    title: "Aggregator tier",
    summary:
      "Which sellers vet402 re-checks first for aggregators, target intervals, and spend caps on that lane.",
    published: "2026-11-30",
  },
];

export const AGG_TIER_SETTINGS_CANON: readonly AggTierSettingCanon[] = [
  {
    name: "AGG_TIER_TOP_N",
    meaning: "Sellers taken from the top of the settlement index",
    unit: "sellers",
    default: AGG_TIER_TOP_N_DEFAULT,
  },
  {
    name: "L1_AGG_TARGET_INTERVAL_H",
    meaning: "Target time between paid checks (L1) of one seller",
    unit: "hours",
    default: L1_AGG_TARGET_INTERVAL_H_DEFAULT,
  },
  {
    name: "L1_AGG_DAILY_CAP_USDC",
    meaning: "Most this tier may spend in one UTC day",
    unit: "USDC",
    default: L1_AGG_DAILY_CAP_USDC_DEFAULT,
  },
  {
    name: "L1_AGG_MAX_PRICE_PER_CALL_USDC",
    meaning: "Highest price paid for one call",
    unit: "USDC",
    default: L1_AGG_MAX_PRICE_PER_CALL_USDC_DEFAULT,
  },
];

export const AGG_TIER_SELECTION_CANON: readonly string[] = [
  "The top AGG_TIER_TOP_N sellers in the settlement index over the last 30 days, ranked by on-chain amount received and by distinct payers.",
  "Sellers on an API key watchlist or with a registered webhook.",
  "A catalog named by an aggregator under a data contract.",
];

/** 正規化して指紋を取る対象。キーの順は JCS が決めるので、ここでの並びは意味を持たない。 */
export const COMMITMENTS_CANON = {
  v: 1,
  kind: "vet402-commitments",
  documents: COMMITMENT_DOCUMENTS,
  aggregatorTier: {
    published: "2026-11-30",
    settings: AGG_TIER_SETTINGS_CANON,
    selection: AGG_TIER_SELECTION_CANON,
    freeCheckTargetIntervalMinutes: 30,
    sharedDailyPaidCheckBudgetUsd: DAILY_BUDGET_USD,
    tierCapInsideSharedBudget: true,
    unsetSettingMeansOff: true,
  },
} as const;

export type CommitmentsHistoryEntry = {
  /** sha256 of the canonical JSON, 64 lowercase hex. */
  readonly hash: string;
  /** UTC day this version went live on vet402.com. */
  readonly publishedOn: string;
};

/** 古い順。末尾が今の基準。行は消さない。 */
export const COMMITMENTS_HISTORY: readonly CommitmentsHistoryEntry[] = [
  { hash: "e26a01eaf613ecde21c65bfb8af95a114f861e0ee44f412a1ae8a1bc7286d943", publishedOn: "2026-12-07" },
];

export const COMMITMENTS_HASH_ALGORITHM = "sha256";
export const COMMITMENTS_CANONICALIZATION = "RFC 8785 JSON Canonicalization Scheme (JCS), UTF-8";

export function commitmentsCanonicalJson(canon: unknown = COMMITMENTS_CANON): string {
  return jcsSerialize(canon);
}

export function commitmentsHash(canon: unknown = COMMITMENTS_CANON): string {
  return createHash("sha256").update(commitmentsCanonicalJson(canon), "utf8").digest("hex");
}

export function currentCommitmentsEntry(): CommitmentsHistoryEntry {
  return COMMITMENTS_HISTORY[COMMITMENTS_HISTORY.length - 1]!;
}
