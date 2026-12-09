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

/**
 * 2026-12-09 オーナー決定「直るまで止める」: true の間、受け口（POST /api/v1/sellers/priority-retest）は支払いを受けずに 503
 * （priority_retest_paused・charged: false）を返し、売り手頁・/sellers/plan・docs/api のカードは止まっている文を出す。
 * 公開の文はこの 1 か所から組む（2026-12-09 監査 N3）。状態を読む GET は止めている間も動く（過去の申し込みを読むため）。
 * 再開は執行部が決める。ここを false にすると、受け口と全部の文が再開後の形になる。
 */
export const PRIORITY_RETEST_PAUSED = true;
