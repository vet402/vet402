// ============================================================
// 支払いを断る時に「次に何をすればよいか」を1文で言う（2026-12-23・高4・中1・低4）。
// 入口: nextStepFor（理由の語 → 文）・nonceWasUsed・payerIsContractWallet・EOA_ONLY_NOTE。
// 呼び手: 売り手枠・Pro・鍵なし Pro・鍵なしの超過分・有料の RWA の 402。
// 注意: ここの文は本文の detail だけに使う。PAYMENT-REQUIRED の中身と理由の語は変えない。
// ============================================================
import { PRO_USDC_CONFIRM_SEC } from "@/lib/billing/pro-usdc-plan";
import { getAddress, type Address, type Hex } from "viem";
import { classifyWalletCode, readBaseWalletCode, type WalletCodeReader } from "@/lib/approve/wallet-code";

/** 402 の説明と断りの両方で言う、払える財布の種類。 */
export const EOA_ONLY_NOTE =
  "Pay from an externally owned account (EOA). Contract wallets such as Safe are not accepted. An EOA with an EIP-7702 delegation can pay when its own key signs and the delegate contract accepts that signature.";

/** 402 の resource.description に入れる短い版。CDP は 500 字を超える説明に判定を返さない（tests/facilitator-resource-1223）。 */
export const EOA_ONLY_SHORT = "Pay from an externally owned account (EOA).";

export const SIGN_AGAIN_DETAIL =
  "Nothing was charged. The time left on this signature is too short. Sign again and send it at once. If a new signature gets the same answer, set the clock of the signing device to the current time.";
const CLOCK_AHEAD_DETAIL =
  "Nothing was charged. The start or end time on this signature does not match the server clock. Set the clock of the signing device to the current time and sign again.";
const MISMATCH_DETAIL =
  "Nothing was charged. The signature was not made by the key of the from address over these payment terms. Sign the terms in this response with the wallet named in from.";

export const CONTRACT_WALLET_REASON = "contract_wallet_not_supported";

const STEPS: Record<string, string> = {
  valid_before_too_soon: SIGN_AGAIN_DETAIL,
  deadline_too_soon: SIGN_AGAIN_DETAIL,
  invalid_exact_evm_payload_authorization_valid_before: SIGN_AGAIN_DETAIL,
  permit2_deadline_expired: SIGN_AGAIN_DETAIL,
  expired_unused: "Nothing was charged. This signature expired before it was used. Sign again to pay.",
  // 売り手枠が 502 の時に閉じた署名を、もう一度送ってきた時（行の理由の語）。
  facilitator_unavailable: "Nothing was charged. This signature is closed. Sign again to pay.",
  not_valid_yet: CLOCK_AHEAD_DETAIL,
  valid_before_too_late: CLOCK_AHEAD_DETAIL,
  authorization_window_too_long: CLOCK_AHEAD_DETAIL,
  invalid_exact_evm_payload_authorization_valid_after: CLOCK_AHEAD_DETAIL,
  signature_does_not_match_from: MISMATCH_DETAIL,
  invalid_exact_evm_payload_signature: MISMATCH_DETAIL,
  [CONTRACT_WALLET_REASON]: `Nothing was charged. The from address is a contract wallet. ${EOA_ONLY_NOTE}`,
  insufficient_funds: "Nothing was charged. The paying wallet does not hold enough of the payment token. Add funds, then sign again.",
  invalid_exact_evm_insufficient_balance:
    "Nothing was charged. The paying wallet does not hold enough of the payment token. Add funds, then sign again.",
  permit2_insufficient_balance:
    "Nothing was charged. The paying wallet does not hold enough of the payment token. Add funds, then sign again.",
  // MPP（Solana）の先払いで、返金した、または返金の手続きに入った取引。答えと返金の両方は渡さない。
  signature_reused:
    "vet402 took this transaction earlier, could not return an answer for it, and its refund was made or has started. It returns no answer now, and this request took no payment. Do not pay again. If the refund did not reach you, send the transaction signature to support@vet402.com.",
  permit2_allowance_required:
    "Nothing was charged. The paying wallet has not approved the Permit2 contract for this token. Send one approve transaction to the token contract with spender 0x000000000022D473030F116dDEE9F6B43aC78BA3, then sign again.",
};

/**
 * vet402 の記録より先にチェーンで使われていた署名。calldata は公開なので、送ってきた人が払った本人だとは言えない。
 * 誰の口座・host にも付けず、払い直しも促さず、窓口へ（2026-12-23 独立点検 低4）。
 */
export const AUTHORIZATION_USED_BEFORE_RECORDED = "authorization_used_before_recorded";

export const USED_BEFORE_RECORDED_DETAIL =
  "This signature was already used on chain before vet402 recorded it, so vet402 cannot tell who sent that payment. Nothing was granted and this request took no payment. If it was your payment, do not pay again. Send the transaction hash to support@vet402.com.";

/** 確認役から答えが無かった時（502）。何も引いていない。記録も残していないので、同じ署名をもう一度送れる。 */
export const FACILITATOR_UNAVAILABLE_DETAIL =
  "Nothing was charged. The payment service did not give an answer. Send the same signature again in a minute, before it expires.";
/**
 * 同じ 502 で、署名の残り時間の下限が長い口（標準のクライアントの署名は 120 秒なので、1 分待つと断られる）。
 * minValiditySec はその口が parsePaymentHeader に渡す下限と同じ値にする。
 */
export function facilitatorUnavailableDetail(minValiditySec: number): string {
  return (
    "Nothing was charged. The payment service did not give an answer. " +
    `Send the same signature again while at least ${minValiditySec} seconds are left before its validBefore. With less time left, sign again and send the new signature at once.`
  );
}
/** 同じ 502 で、その署名の行を閉じた時（売り手枠）。署名し直しが要る。 */
export const FACILITATOR_UNAVAILABLE_SIGN_AGAIN_DETAIL =
  "Nothing was charged. The payment service did not give an answer. This signature is closed. Sign again in a minute.";

/** settle が残高不足で断られた後の語か。 */
function fundsWereShort(reason: string): boolean {
  return /insufficient_(funds|balance)/i.test(reason);
}

/**
 * Pro・鍵なし Pro・売り手枠で、settle の段で断られた時の次の手。断った署名は期限まで生きていて、その間は別の署名を受けない。
 * 残高不足なら、Pro と鍵なし Pro（sameSignaturePays）は入金の後に同じ署名で払える。売り手枠は断った署名を二度と送らない（低1）。
 * Pro の 2 つは、期限の後も PRO_USDC_CONFIRM_SEC はチェーンの確認を待ち、新しい署名を受けない。案内の時刻にそれを足す。
 */
export function nextStepAfterSettleRefusal(
  reason: string,
  validBefore: number,
  nowSec: number,
  sameSignaturePays: boolean,
): string | null {
  const newSignatureAt = validBefore + (sameSignaturePays ? PRO_USDC_CONFIRM_SEC : 0);
  if (nowSec >= newSignatureAt) return nextStepFor(reason);
  const until = new Date(newSignatureAt * 1000).toISOString();
  if (!fundsWereShort(reason)) {
    return `${nextStepFor(reason) ?? "Nothing was charged. The payment service refused this signature."} A new signature is accepted after ${until}.`;
  }
  const short = "Nothing was charged. The paying wallet does not hold enough of the payment token.";
  return sameSignaturePays && nowSec < validBefore
    ? `${short} Add funds, then send this same PAYMENT-SIGNATURE again before ${new Date(validBefore * 1000).toISOString()}, or sign again after ${until}. Until then a new signature is not accepted.`
    : `${short} Add funds, then sign again after ${until}. Until then a new signature is not accepted, and this signature is not used again.`;
}

/** 理由の語に、次の手の文があれば返す。知らない語には付けない（憶測の案内を出さない）。 */
export function nextStepFor(reason: string | null | undefined): string | null {
  return reason && Object.hasOwn(STEPS, reason) ? STEPS[reason]! : null;
}

/** 有料チェックと有料の検索の 402 に付ける次の手。署名した財布の理由（2 つ）だけで、ほかの理由の本文は変えない。 */
export function signerStepFor(reason: string | null | undefined): string | null {
  return reason === CONTRACT_WALLET_REASON || reason === "signature_does_not_match_from" ? nextStepFor(reason) : null;
}

/** facilitator が「その nonce はもう使われた」と言った時の語。誰かがチェーンに出したので、「課金していない」とは言えない。 */
export function nonceWasUsed(reason: string | null | undefined): boolean {
  return /nonce/i.test(reason ?? "") && !/invalid_nonce_format/i.test(reason ?? "");
}

/** 検査が通らない理由が「もう使われた」だけでは決まらない語。使用済みの nonce でも、模擬実行の失敗として返ることがある。 */
export function mayHideUsedNonce(reason: string | null | undefined): boolean {
  return /simulation|transaction_failed|unexpected/i.test(reason ?? "");
}

const CODE_TIMEOUT_MS = 2_000;
/** 署名の合わないヘッダは誰でも送れるので、チェーンの読みは 1 分にこの回数まで（インスタンスごと）。 */
const CODE_READS_PER_MINUTE = 30;
let windowStart = 0;
let reads = 0;
let readerForTest: WalletCodeReader | null = null;

export function setPayerCodeReaderForTest(reader: WalletCodeReader | null): void {
  readerForTest = reader;
  windowStart = 0;
  reads = 0;
}

/**
 * 署名が from と合わなかった後にだけ呼ぶ。契約の財布だと分かる時だけ true。読めない時は false（今までの答え）。
 * 65 バイトより長い署名は EOA の鍵では作れない。65 バイトでも契約の財布（所有者 1 人の Safe など）はありうるので、コードを読む。
 */
export async function payerIsContractWallet(
  from: string,
  signature: string,
  readCode: WalletCodeReader = readBaseWalletCode,
): Promise<boolean> {
  if ((signature.length - 2) / 2 > 65) return true;
  const now = Date.now();
  if (now - windowStart >= 60_000) {
    windowStart = now;
    reads = 0;
  }
  if (reads >= CODE_READS_PER_MINUTE) return false;
  reads++;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const code = await Promise.race([
      (readerForTest ?? readCode)(getAddress(from) as Address),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), CODE_TIMEOUT_MS);
      }),
    ]);
    return typeof code === "string" && classifyWalletCode(code as Hex) === "contract";
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** 署名が合わない時の理由の語。契約の財布なら、署名の誤りとは言わない。 */
export async function signatureRefusal(
  auth: { from: string },
  signature: unknown,
  readCode?: WalletCodeReader,
): Promise<string> {
  const contract = await payerIsContractWallet(auth.from, typeof signature === "string" ? signature : "0x", readCode);
  return contract ? CONTRACT_WALLET_REASON : "signature_does_not_match_from";
}
