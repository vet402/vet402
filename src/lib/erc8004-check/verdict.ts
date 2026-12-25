// ============================================================
// feedbackAddressKind、addressesEqual、payerLinkable、triFromMatchesClient、PaymentNetworkKind、evaluateRecipientCheck、classifyRecipient、decideVerdict を export する。
// 入口: feedbackAddressKind、addressesEqual、payerLinkable、triFromMatchesClient、PaymentNetworkKind、evaluateRecipientCheck、classifyRecipient、decideVerdict。
// ============================================================
import { isAddress } from "viem";
import type { AgentPayTargets } from "./payto";
import type { Erc8004CheckChecks, Erc8004CheckMismatchReason, Erc8004CheckTriState, Erc8004CheckUnreadableReason, Erc8004CheckVerdict } from "./types";

const STELLAR_ADDR = /^G[A-Z2-7]{55}$|^C[A-Z0-9]{55}$/;

export function feedbackAddressKind(addr: string): "evm" | "stellar" | "other" {
  const t = addr.trim();
  if (isAddress(t)) return "evm";
  if (STELLAR_ADDR.test(t)) return "stellar";
  return "other";
}

export function addressesEqual(a: string, b: string): boolean {
  const ak = feedbackAddressKind(a);
  const bk = feedbackAddressKind(b);
  if (ak === "evm" && bk === "evm") return a.toLowerCase() === b.toLowerCase();
  if (ak === "stellar" && bk === "stellar") return a === b;
  return a === b;
}

/** Writer (client) とチェーン上の payer が同じ名前空間で照合できるか。 */
export function payerLinkable(client: string, from: string | null): boolean {
  if (!from) return false;
  return feedbackAddressKind(client) === feedbackAddressKind(from);
}

export function triFromMatchesClient(client: string, from: string | null): Erc8004CheckTriState {
  if (!from) return "unknown";
  if (!payerLinkable(client, from)) return "unknown";
  return addressesEqual(client, from) ? "pass" : "fail";
}

export type PaymentNetworkKind = "evm" | "tempo" | "solana" | "xrpl" | "stellar" | "unsupported";

export function evaluateRecipientCheck(
  movementTo: string | null,
  proofTo: string | null,
  paymentKind: PaymentNetworkKind,
  inPayTargets: (to: string | null) => boolean,
  payTargets?: Pick<AgentPayTargets, "vet402IndexedPayTo">,
): Erc8004CheckTriState {
  const c = classifyRecipient(movementTo, proofTo, paymentKind, inPayTargets, payTargets);
  return c === "unconfirmed" ? "unknown" : c;
}

/**
 * evaluateRecipientCheck と同じ判定に、「対応表に行が無いので fail と言えないだけで、
 * 宛先は owner でも agentWallet でもない」を "unconfirmed" として足したもの。
 * unconfirmed の支払いは verified の語で通さない（11/22 証明の監査 whitehat-R5-3 / adversary-N3）。
 */
export function classifyRecipient(
  movementTo: string | null,
  proofTo: string | null,
  paymentKind: PaymentNetworkKind,
  inPayTargets: (to: string | null) => boolean,
  payTargets?: Pick<AgentPayTargets, "vet402IndexedPayTo">,
): Erc8004CheckTriState | "unconfirmed" {
  // pass は取引から読んだ宛先の一致だけ。feedback の本文が名乗る宛先（proofTo）だけでは pass にしない
  // （11/22 証明の監査2 whitehat 中1。申告を owner にして別の住所へ払った取引で verified が出ていた）。
  if (inPayTargets(movementTo)) return "pass";
  if (!movementTo) return "unknown";
  if (paymentKind !== "evm" && paymentKind !== "tempo") {
    if (proofTo && addressesEqual(movementTo, proofTo)) return "unknown";
  }
  const canAssertMismatch = payTargets?.vet402IndexedPayTo === true;
  return canAssertMismatch ? "fail" : "unconfirmed";
}

function mismatchReasons(checks: Erc8004CheckChecks, txFailed?: boolean): Erc8004CheckMismatchReason[] {
  const reasons: Erc8004CheckMismatchReason[] = [];
  if (checks.feedback_hash === "fail") reasons.push("feedback_hash");
  if (txFailed) reasons.push("tx_failed");
  if (checks.tx_exists === "fail") reasons.push("tx_not_found");
  if (checks.to_matches_agent_payTo_or_wallet === "fail") reasons.push("recipient");
  if (checks.amount === "fail") reasons.push("amount");
  if (checks.token === "fail") reasons.push("token");
  return reasons;
}

/**
 * 守る条件（tests/erc8004-verdict-table.test.ts が全組み合わせで確かめる）:
 * - mismatch は、どれかの検査が fail の時だけ。reasons は fail した検査と一致する。unknown から mismatch は作らない。
 * - 取引を読めていない時は verified の語を返さず、unreadable にする。
 * - ERC-8004 の proofOfPayment に金額の欄は無い。証明が金額を書いていない（amountStated が false）時の amount: unknown は、
 *   それだけでは判定を変えない。証明が金額を書いているのに読めなかった時は verified にしない。
 */
export function decideVerdict(
  checks: Erc8004CheckChecks,
  hadPayment: boolean,
  opts: {
    recipientUnconfirmed?: boolean;
    amountStated?: boolean;
    txFailed?: boolean;
    feedbackOnChainData?: boolean;
    feedbackHashUnreadableReason?: Erc8004CheckUnreadableReason;
  } = {},
): { verdict: Erc8004CheckVerdict; reasons?: Erc8004CheckMismatchReason[]; unreadable_reason?: Erc8004CheckUnreadableReason } {
  const reasons = mismatchReasons(checks, opts.txFailed);
  if (reasons.length > 0) return { verdict: "mismatch", reasons };
  const hashBlocks =
    checks.feedback_hash !== "pass" && opts.feedbackOnChainData !== true;
  if (hashBlocks) {
  const unreadable =
    opts.feedbackHashUnreadableReason ??
    (checks.feedback_hash === "unknown" ? "feedback_uri_unreadable" : "feedback_uri_unreadable");
    return { verdict: "unreadable", unreadable_reason: unreadable };
  }
  if (checks.tx_exists !== "pass" && !hadPayment) return { verdict: "unreadable", unreadable_reason: "payment_tx_unreadable" };

  // 宛先が owner でも agentWallet でもないのに対応表に行が無いだけの支払いは、verified の語で通さない（fail でもない）。
  if (opts.recipientUnconfirmed === true) return { verdict: "payment_recipient_unverified" };

  if (checks.to_matches_agent_payTo_or_wallet !== "pass" || checks.from_matches_client !== "pass") {
    return { verdict: "verified_payment_unlinked_client" };
  }
  const amountOk = checks.amount === "pass" || opts.amountStated === false;
  if (amountOk && checks.token === "pass") return { verdict: "verified" };
  return { verdict: "unreadable", unreadable_reason: "payment_tx_unreadable" };
}
