// ============================================================
// 判定規則の版（発効 UTC）。読み手は rulesVersionAt(at) だけ使う。
// 版の文字列はこの表だけに直書きする（src の他ファイルに 2026-12-15.1 等を置かない）。
// ============================================================

/** 発効 UTC 時刻の昇順。時刻が最初の行より前なら最初の行の版を返す。 */
export const DECISION_RULES_VERSION_SCHEDULE = [
  { version: "2026-11-30.1", effectiveAtUtc: "2026-11-30T00:00:00.000Z" },
  { version: "2026-12-15.1", effectiveAtUtc: "2026-12-15T00:00:00.000Z" },
] as const;

/** Integrity 1.3 と METHOD_LIMIT の改定が公開面に出る UTC 瞬間（2026-12-15.1 の発効と同じ）。 */
export const INTEGRITY_1_3_EFFECTIVE_MS = Date.parse(DECISION_RULES_VERSION_SCHEDULE[1].effectiveAtUtc);

/**
 * 研究データセット・回帰 JSON に刻む版の基準時刻。main が 2026-11-30.1 を固定していたのと同じバイトにする。
 * 12/15 発効前の任意の時刻でよいが、凍結成果物の意味を固定するため 2026-12-14 末 UTC を使う。
 */
export const RESEARCH_DATASET_RULES_AT = new Date("2026-12-14T23:59:59.999Z");

export function rulesVersionAt(at: Date): string {
  const t = at.getTime();
  if (!Number.isFinite(t)) throw new Error("rulesVersionAt: invalid Date");
  let version: string = DECISION_RULES_VERSION_SCHEDULE[0].version;
  for (const row of DECISION_RULES_VERSION_SCHEDULE) {
    if (t >= Date.parse(row.effectiveAtUtc)) version = row.version;
  }
  return version;
}