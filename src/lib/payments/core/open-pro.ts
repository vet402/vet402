import type { PaymentState } from "./machine";

/** 開いた行の判定に使う、行の見え方。 */
export type ProOpenView = {
  state: PaymentState;
  leaseActive: boolean;
  settleCalls: number;
};

/**
 * 署名なしの Pro POST が「Do not pay again」で止める行。
 *
 * released は止めない。finishReleased は unresolved_calls = 0 かつ放送前の拒否のときだけ、
 * releaseReceived は未送信の received からだけ入る。どちらの入口でも、こちらの settle は
 * お金を動かしていない。署名は validBefore まで第三者が使え、released → settled は許される。
 * その読み直しは proRowNeedsChainRead（cron）が持つ。ここでは新しい支払いを止めない。
 *
 * pending（施設の settlement_unknown を含む）と、まだこちらが送り得る received・
 * 期限の切れた settling は止める。生きているリースの settling は、その要求が答えを持つので含めない。
 * failed は settle_calls が 0 でも 1 以上でも終わりであり、止めない。
 */
export function proRowBlocksNewPayment(row: ProOpenView): boolean {
  if (row.leaseActive) return false;
  switch (row.state) {
    case "pending":
    case "received":
    case "settling":
      return true;
    case "released":
    case "failed":
    case "settled":
      return false;
    default: {
      const never: never = row.state;
      return never;
    }
  }
}

/**
 * cron がチェーンを読む行。新しい支払いを止める行に加え、released も読む。
 * released を外すと、第三者の着金が付与されない。
 */
export function proRowNeedsChainRead(row: ProOpenView): boolean {
  if (row.leaseActive) return false;
  switch (row.state) {
    case "received":
    case "settling":
    case "pending":
    case "released":
      return true;
    case "settled":
    case "failed":
      return false;
    default: {
      const never: never = row.state;
      return never;
    }
  }
}
