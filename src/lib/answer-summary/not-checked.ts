// ============================================================
// 売り手の記録を読まずに返した答え（400・429・503）の先頭の要約。check と decision?url= が使う。
// 入口: notCheckedSummary。do はいつも do_not_pay。判定でも「記録なし」でもないと、answer と record.tests の両方で言う。
// 1 日の無料枠の 402（keyless_daily_limit）には足さない: 本文は PAYMENT-REQUIRED と同じ支払いの条件で、1 字も変えない決まり
// （tests/keyless-daily-limit-count.test.ts）。vet402 自身の枠だとは、その message が言う。
// ============================================================
import { MONEY_BEFORE_PAYING, type AnswerSummary } from "./summary";

export type NotCheckedReason = "bad_request" | "unavailable" | "minute_limit" | "monthly_limit";

const SAID: Record<NotCheckedReason, { answer: string; next: string }> = {
  bad_request: {
    answer: "vet402 did not check a seller, because it could not use this request.",
    next: "Do not pay on this answer. Correct the request as message says and send it again.",
  },
  unavailable: {
    answer: "vet402 could not read its records just now, so this answer says nothing about the URL.",
    next: "Do not pay on this answer. Send the same request again in a minute.",
  },
  minute_limit: {
    answer: "vet402 did not check this URL. This IP reached the limit for one minute.",
    next: "Do not pay on this answer. Wait the seconds in the Retry-After header and send the same request again.",
  },
  monthly_limit: {
    answer: "vet402 did not check this URL. The monthly quota of this API key is used.",
    next: "Do not pay on this answer. message says how to go on.",
  },
};

export function notCheckedSummary(reason: NotCheckedReason): AnswerSummary {
  return {
    answer: SAID[reason].answer,
    do: "do_not_pay",
    next: SAID[reason].next,
    money: { about: MONEY_BEFORE_PAYING, moved: "not_checked", amount: null, network: null, to: null, at: null, amount_vs_last_price: "not_compared" },
    record: { last_price: null, last_paid_to: null, last_delivered_at: null, tests: "vet402 did not read its purchases for this answer" },
  };
}
