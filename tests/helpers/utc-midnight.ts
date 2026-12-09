// ============================================================
// 試験を UTC の日の境の直前に始めない（2026-12-09・l1-tier-agg-lane.pg.test.ts が 00:00:00Z ちょうどに落ちた）。
//
// 1 つの試験の中で「種を入れる（now()）→ runL1Batch（今日の使った額・上限を utcDayStart で数える）→ 今日の行を読む」が
// 日の境をまたぐと、種と実行と読みが別の UTC 日になり、作りの正しさと関係なく落ちる。境の直前 marginMs の間に呼ばれたら、
// 境の 1 秒後まで待ってから始める。DB の now() と試験の時計は同じ機械の時計。
// ============================================================

/** 次の UTC 0 時までが marginMs 以下なら、境の 1 秒後までのミリ秒。そうでなければ 0。 */
export function msToWaitBeforeUtcMidnight(nowMs: number, marginMs: number): number {
  const next = Math.floor(nowMs / 86_400_000) * 86_400_000 + 86_400_000;
  const left = next - nowMs;
  return left <= marginMs ? left + 1_000 : 0;
}

/** 境の直前なら境の後まで待つ。待ったミリ秒を返す。 */
export async function awayFromUtcMidnight(
  marginMs = 15_000,
  now: () => number = Date.now,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<number> {
  const wait = msToWaitBeforeUtcMidnight(now(), marginMs);
  if (wait > 0) await sleep(wait);
  return wait;
}
