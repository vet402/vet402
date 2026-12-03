// tier_agg スケジューラ旗。候補の選び方と購入は l1-runner（決済インデックス SQL + tierAggGate）のみ。

/** 旗は "1" のときだけ。未設定・0・その他はオフ。 */
export function tierAggSchedulerEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.L1_AGG_SCHEDULER === "1";
}