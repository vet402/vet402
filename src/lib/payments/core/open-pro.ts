// ============================================================
// ProOpenView、proRowBlocksNewPayment、proRowNeedsChainRead を export する。
// 入口: ProOpenView、proRowBlocksNewPayment、proRowNeedsChainRead。
// ============================================================
import type { PaymentState } from "./machine";

/** 開いた行の判定に使う、行の見え方。 */
export type ProOpenView = {
  state: PaymentState;
  leaseActive: boolean;
  settleCalls: number;
  /** unix 秒。released を止めるかは、この値と nowSec で決める。 */
  validBefore?: number;
  /** unix 秒。released の判定に使う。無い released は止める（読めないまま通さない）。 */
  nowSec?: number;
};

/**
 * 新しい Pro の支払いを止める行。
 *
 * released は、行に残っている validBefore より前だけ止める。finishReleased はその列を消さない。
 * 期限以降（nowSec >= validBefore）はこの関数では止めない。新しい nonce を settle してよいかは
 * pro-open-confirm がチェーンで決める。validBefore だけでは「もう使えない」にしない。
 * 読み直しは proRowNeedsChainRead（cron）が、期限内でも期限後でも released を読む。
 *
 * pending・received・settling は止める。生きているリースの settling も止める（settle の最中に別の nonce を通さない）。
 * failed と settled は止めない。
 */
export function proRowBlocksNewPayment(row: ProOpenView): boolean {
  switch (row.state) {
    case "pending":
    case "received":
    case "settling":
      return true;
    case "released":
      if (row.validBefore === undefined || row.nowSec === undefined) return true;
      return row.nowSec < row.validBefore;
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
 * cron がチェーンを読む行。期限内の released も、期限後の released も読む。
 * released を外すと、第三者の着金が付与されない。生きているリースは読まない。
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
