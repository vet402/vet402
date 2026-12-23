// 計算した残り時間から AbortSignal を作る所を 1 か所に集める。
// timeoutSignal を export する。

/** setTimeout と AbortSignal.timeout が受ける上限（2^31 − 1 ms、約 24.8 日）。 */
const MAX_DELAY_MS = 2_147_483_647;

/**
 * AbortSignal.timeout for a computed budget.
 *
 * AbortSignal.timeout throws ERR_OUT_OF_RANGE on a fraction or a negative number.
 * 2026-12-23: half of an odd remaining time (8997.5) made a BNB payer read fail
 * before any request was sent. Rounded down, so a call never outlives its budget
 * by the rounding. A budget that is used up becomes 1 ms. NaN is a used-up budget.
 */
export function timeoutSignal(ms: number): AbortSignal {
  const whole = Number.isNaN(ms) ? 1 : Math.floor(ms);
  return AbortSignal.timeout(Math.min(MAX_DELAY_MS, Math.max(1, whole)));
}
