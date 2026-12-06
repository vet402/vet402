// 有料の優先測り直しの値段（2026-12-07 オーナー承認）。値段はここだけで決める。
// 受け口・402 の条件・公開の文書（docs/api のカード・売り手頁）はこの定数を読む。docs/openapi.yaml は手で同じ値を書き、
// tests/priority-retest.test.ts が食い違いを落とす。

/** 1 回の値段。Base の USDC の最小単位（6 桁）で 5 USDC。 */
export const PRIORITY_RETEST_PRICE_UNITS = 5_000_000;
/** USDC の桁。 */
const USDC_DECIMALS = 6;

/** 値段を x402 の amount（整数の文字列）で。 */
export function priorityRetestPriceAtomic(): string {
  return String(PRIORITY_RETEST_PRICE_UNITS);
}

/** 人が読む値段（例: "5 USDC"）。 */
export function priorityRetestPriceLabel(): string {
  return `${PRIORITY_RETEST_PRICE_UNITS / 10 ** USDC_DECIMALS} USDC`;
}

/** 無料の申し込みの入口（売り手頁の案内と同じ）。有料の口を開いた後も残す。 */
export const PRIORITY_RETEST_FREE_PATH = "https://vet402.com/sellers/plan";
