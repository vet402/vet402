// ============================================================
// 画面の側で併記する 2026-12-08.2 の 1 文（2026-12-08 執行部の指示 6）。
//
// 規則の文（rules-text.ts）・理由コードの意味（reason-codes.ts）・理由の文（reason-text.ts）は版ごとに固定し、
// 2026-12-08.1 の文を変えない（tests/l1-async-result-follow.test.ts）。その文には「vet402 does not fetch the result later」
// とあるが、2026-12-08.2 の発効（ASYNC_RESULT_COUNTED_SINCE_MS）からは 202 の結果を取りに行く。
// 画面と /check・/decision の reasons[].text では、固定した文のあとにこの 1 文を足して、今の扱いを読めるようにする。
// ============================================================
import { ASYNC_RESULT_COUNTED_SINCE_MS, ASYNC_RESULT_RULES_ROW } from "./rules-version";

/** 202 と結果を見届けていない払いを語る理由コード。 */
export const ASYNC_RESULT_NOTE_CODES: ReadonlySet<string> = new Set(["l1_paid_not_delivered", "l1_paid_result_unseen"]);

export const ASYNC_RESULT_SCREEN_NOTE =
  `Since rules ${ASYNC_RESULT_RULES_ROW.version}, vet402 fetches the result URL named in a 202 Accepted body (no payment) and counts the purchase as delivered once that answer says the job is complete.`;

/** 固定した文のあとに 2026-12-08.2 の 1 文を足す（発効より前の時刻と、対象でないコードはそのまま）。 */
export function withAsyncResultNote(code: string, text: string, nowMs: number = Date.now()): string {
  if (!ASYNC_RESULT_NOTE_CODES.has(code) || nowMs < ASYNC_RESULT_COUNTED_SINCE_MS) return text;
  if (text.includes(ASYNC_RESULT_SCREEN_NOTE)) return text;
  return `${text} ${ASYNC_RESULT_SCREEN_NOTE}`;
}
