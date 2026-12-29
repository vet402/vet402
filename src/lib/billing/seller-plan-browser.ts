// Browser seller-plan flow: parse 402, Base gate, EIP-3009 PAYMENT-SIGNATURE (x402 v2).
// Wallet signing uses the same eth_signTypedData_v4 shape as ApproveWallet.
import { getAddress, type Hex } from "viem";

import {
  BASE_CHAIN_ID,
  USDC,
  b64json,
  type BaseUsdcPaymentRequirements,
} from "@/lib/x402/base-usdc";
import { sellerPlanUsdFromAtomic } from "@/lib/billing/seller-plan-tiers";
import { CDP_PRE_BROADCAST_REASONS } from "@/lib/payments/core/cdp-port";
import {
  SELLER_PLAN_PATH,
  SELLER_PLAN_PROOF_CONFIRM_PATH,
  SELLER_PLAN_PROOF_PATH,
  SELLER_PLAN_PAY_TO,
  SELLER_PLAN_TIER_299,
  sellerPlanWellKnownUrl,
} from "@/lib/billing/seller-plan-terms";
import type { EthProvider } from "@/lib/wallet/eip1193";
import { ethSignTypedDataV4, walletErrorKind, walletErrorText } from "@/lib/wallet/eip1193";

export const SELLER_PLAN_FUNNEL_EVENTS = {
  proofIssued: "seller_plan_proof_issued",
  proofConfirmed: "seller_plan_proof_confirmed",
  paid: "seller_plan_paid",
} as const;

export type SellerPlanBrowserPhase = "idle" | "issued" | "proven" | "paid";

/** Matches seller-plan-core SELLER_PLAN_BROWSER_PAY_HEADER. */
export const SELLER_PLAN_BROWSER_PAY_HEADER = "x-vet402-seller-plan-browser";

/** Matches seller-plan-core SELLER_PLAN_PROOF_HEADER. */
export const SELLER_PLAN_PROOF_HEADER = "x-vet402-seller-plan-proof";

/** Short default when the 402 omits maxTimeoutSeconds. */
export const SELLER_PLAN_SIGN_TIMEOUT_DEFAULT_SEC = 300;

/** Longest window this page signs. The 402 names a window of at most this long, and a shorter one there wins. */
export const SELLER_PLAN_SIGN_TIMEOUT_MAX_SEC = 900;

export type SellerPlanBrowserPhaseAction = "issue_proof" | "confirm_proof" | "pay_settled";

/** Rebuild phase from this host, a stored proof, and the grant GET. A different host starts over. */
export function sellerPlanBrowserPhaseFromHostState(input: {
  storedProof: string | null;
  proofAccepted: boolean;
  active: boolean;
}): SellerPlanBrowserPhase {
  if (input.active) return "paid";
  if (input.proofAccepted) return "proven";
  if (input.storedProof) return "issued";
  return "idle";
}

/** Apply an async phase change only when the host that started the work is still on screen. */
export function sellerPlanBrowserPhaseAfterHostAsync(
  startedHost: string,
  currentHost: string,
  phase: SellerPlanBrowserPhase,
  action: SellerPlanBrowserPhaseAction,
): SellerPlanBrowserPhase {
  if (startedHost !== currentHost) return phase;
  return transitionSellerPlanBrowserPhase(phase, action);
}

/** paid is terminal: no action changes phase away from paid. */
export function transitionSellerPlanBrowserPhase(
  phase: SellerPlanBrowserPhase,
  action: SellerPlanBrowserPhaseAction,
): SellerPlanBrowserPhase {
  if (phase === "paid") return "paid";
  switch (action) {
    case "issue_proof":
      if (phase === "idle" || phase === "issued") return "issued";
      return phase;
    case "confirm_proof":
      if (phase === "issued") return "proven";
      return phase;
    case "pay_settled":
      return "paid";
    default:
      return phase;
  }
}

export function sellerPlanBrowserMayIssueProof(phase: SellerPlanBrowserPhase): boolean {
  return phase === "idle" || phase === "issued";
}

export function sellerPlanBrowserMayConfirmProof(phase: SellerPlanBrowserPhase, hasToken: boolean): boolean {
  return hasToken && phase === "issued";
}

export function sellerPlanBrowserMayPay(phase: SellerPlanBrowserPhase): boolean {
  return mayRequestPaymentSignature(phase);
}

export function sellerPlanBrowserPaymentStorageKey(host: string): string {
  return `vet402:seller-plan:payment-header:${host}`;
}

export function sellerPlanBrowserProofStorageKey(host: string): string {
  return `vet402:seller-plan:proof:${host}`;
}

export function sellerPlanBrowserRememberProof(
  host: string,
  token: string,
  storage: Pick<Storage, "setItem">,
): void {
  storage.setItem(sellerPlanBrowserProofStorageKey(host), token);
}

export function sellerPlanBrowserReadProof(host: string, storage: Pick<Storage, "getItem">): string | null {
  const token = storage.getItem(sellerPlanBrowserProofStorageKey(host));
  return typeof token === "string" && /^[0-9a-f]{64}$/.test(token) ? token : null;
}

export function sellerPlanGrantStatusHeaders(proofToken: string | null | undefined): HeadersInit | undefined {
  if (!proofToken) return undefined;
  return { [SELLER_PLAN_PROOF_HEADER]: proofToken };
}

export function sellerPlanBrowserForgetStoredSignature(
  host: string,
  storage: Pick<Storage, "removeItem">,
): void {
  storage.removeItem(sellerPlanBrowserPaymentStorageKey(host));
}

export function sellerPlanPayPostUrl(host: string): string {
  return `${SELLER_PLAN_PATH}?host=${encodeURIComponent(host)}`;
}

export function sellerPlanGrantStatusUrl(host: string): string {
  return `${SELLER_PLAN_PATH}?host=${encodeURIComponent(host)}`;
}

/** Atomic USDC units only. "99.0" is not equal to "99000000". */
export function sellerPlanAtomicAmountsEqual(left: string, right: string): boolean {
  if (!/^[1-9]\d*$/.test(left) || !/^[1-9]\d*$/.test(right)) return false;
  return BigInt(left) === BigInt(right);
}

export function sellerPlanGrantActiveMessage(periodEnd: string): string {
  return `This seller plan is active until ${periodEnd}.`;
}

export function sellerPlanGrantAlreadyActiveMessage(): string {
  return "This seller plan is already active for this host.";
}

/** Status GET did not return 200 with a boolean active field. Do not quote or sign. */
export const SELLER_PLAN_STATUS_UNKNOWN_MESSAGE =
  "vet402 could not confirm the seller plan status and did not take a payment, so wait a moment and try again.";

export function sellerPlanGrantStatusKnown(
  statusRes: { ok: boolean },
  status: SellerPlanGrantStatusBody,
): status is SellerPlanGrantStatusBody & { active: boolean } {
  if (sellerPlanProofReissueRequired(statusRes, status)) return false;
  return statusRes.ok && typeof status.active === "boolean";
}

export function sellerPlanProofUrl(): string {
  return SELLER_PLAN_PROOF_PATH;
}

export function sellerPlanProofConfirmUrl(): string {
  return SELLER_PLAN_PROOF_CONFIRM_PATH;
}

export function sellerPlanWellKnownDisplay(host: string): string {
  return sellerPlanWellKnownUrl(host);
}

/** Pay with a signature is allowed only after proof confirm succeeded. */
export function mayRequestPaymentSignature(phase: SellerPlanBrowserPhase): boolean {
  return phase === "proven";
}

export function baseChainGateMessage(chainId: number | null): string | null {
  if (chainId === BASE_CHAIN_ID) return null;
  if (chainId === null) return "vet402 could not read the wallet's network, so nothing was signed. Press Sign payment on Base to ask the wallet again.";
  return `This payment is on Base (chain id ${BASE_CHAIN_ID}). The wallet stayed on chain id ${chainId}. Approve the switch to Base in the wallet, then press Sign payment on Base again.`;
}

/** 署名の前か署名の窓で止まった時の文。支払いの POST はまだ送っていないので、お金は動いていない（POST の後の失敗は hold になり、ここへ来ない）。 */
export function sellerPlanWalletErrorMessage(error: unknown): string {
  const head = "No payment was taken.";
  switch (walletErrorKind(error)) {
    case "refused":
      return `${head} The signature was declined in the wallet. Press Sign payment on Base to open it again.`;
    case "pending":
      return `${head} The wallet already has a request open. Open the wallet and finish it, then press Sign payment on Base again.`;
    case "unauthorized":
      return `${head} The wallet no longer shares this account with this page. Press Use another account and pick it again.`;
    case "wrong_chain":
      return `${head} The wallet was still changing networks. Press Sign payment on Base again.`;
    default: {
      const raw = walletErrorText(error);
      return `${head} The signing step did not finish. Press Sign payment on Base again or use another account.${raw ? ` The error said: ${raw}` : ""}`;
    }
  }
}

/** The account changed in the wallet while the payment was being prepared, so the page and the wallet window would name different accounts. */
export const SELLER_PLAN_ACCOUNT_CHANGED_MESSAGE =
  "No payment was taken. The account changed in the wallet before the signature. Check the connected account on this page, then press Sign payment on Base again.";

/** 接続の失敗。利用者が断った時だけ「断った」と言う。 */
export function sellerPlanConnectErrorMessage(error: unknown): string {
  const kind = walletErrorKind(error);
  if (kind === "refused") return "The connection was declined in the wallet. Press Connect again to retry.";
  if (kind === "pending") return "The wallet already has a request open. Open the wallet and finish it, then press Connect again.";
  const raw = walletErrorText(error);
  return `The wallet did not connect. Unlock the wallet and press Connect again.${raw ? ` The wallet said: ${raw}` : ""}`;
}

/** Safe などのコントラクトの財布。この支払いは EOA の署名だけなので、署名の前に止める。
 * EIP-7702 の委任（0xef0100…）はここでは止めない。その署名は USDC が委任先の ERC-1271（isValidSignature）に聞いて決める:
 * MetaMask の標準の委任先は通り、ERC-1271 の無い委任先は決済の前に断られる（お金は動かない）。実測 2026-12-23。 */
export const SELLER_PLAN_CONTRACT_WALLET_MESSAGE =
  "No payment was taken. This account is a smart contract wallet, and this payment needs a plain account signature. Press Use another account.";

export function sellerPlanCodeIsContractWallet(code: unknown): boolean {
  return typeof code === "string" && /^0x[0-9a-fA-F]+$/.test(code) && !/^0xef0100[0-9a-fA-F]{40}$/i.test(code);
}

/** 答えの Date ヘッダ（サーバーの時刻・秒）。無ければ null。端末の時計がずれていると validBefore が短すぎ・長すぎで断られる。 */
export function serverDateSec(res: Response): number | null {
  const ms = Date.parse(res.headers.get("date") ?? "");
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

export type SellerPlan402Body = {
  accepts?: { amount: string; payTo?: string; network?: string; scheme?: string }[];
  sellerPlan?: { amountAtomic?: string; tier?: string };
};

/** Atomic amount from a proven-host 402 (header body or JSON). */
export function amountAtomicFromSellerPlan402(body: SellerPlan402Body): string | null {
  const fromAccept = body.accepts?.[0]?.amount;
  if (typeof fromAccept === "string" && /^\d+$/.test(fromAccept)) return fromAccept;
  const fromPlan = body.sellerPlan?.amountAtomic;
  if (typeof fromPlan === "string" && /^\d+$/.test(fromPlan)) return fromPlan;
  return null;
}

export function priceLabelFromAtomic(amountAtomic: string): string {
  return `${sellerPlanUsdFromAtomic(amountAtomic)} USDC`;
}

/** Client spend cap for @x402 (default $1 cap). Highest seller tier only. */
export function sellerPlanBrowserSpendCap(): string {
  return `$${SELLER_PLAN_TIER_299.usd}`;
}

const SELLER_PLAN_MAX_ATOMIC = SELLER_PLAN_TIER_299.amountAtomic;

/** Fresh 402 must match what the page showed and stay within the seller-plan tier cap (and payTo). */
export function sellerPlanQuoteSafeToSign(
  displayAtomic: string | null,
  paymentRequiredBody: SellerPlan402Body & { x402Version?: number },
): boolean {
  if (!displayAtomic || !pageAmountMatches402(displayAtomic, paymentRequiredBody)) return false;
  const atomic = amountAtomicFromSellerPlan402(paymentRequiredBody);
  if (!atomic || BigInt(atomic) > BigInt(SELLER_PLAN_MAX_ATOMIC)) return false;
  const accept = paymentRequiredBody.accepts?.[0];
  if (!accept?.payTo) return false;
  try {
    return getAddress(accept.payTo) === getAddress(SELLER_PLAN_PAY_TO);
  } catch {
    return false;
  }
}

/** 200 with charged:false or without ok/charged must not drive the paid UI or funnel. */
export function sellerPlanBrowserPaymentSettled(body: {
  ok?: boolean;
  charged?: boolean | "unknown";
  error?: string;
}): boolean {
  if (body.charged === false) return false;
  if (body.error === "seller_plan_already_paid") return false;
  if (body.ok === true) return true;
  if (body.charged === true) return true;
  return false;
}

export const SELLER_PLAN_SETTLEMENT_PENDING_MESSAGE =
  "Payment received. The seller plan activates when settlement finishes on Base.";

/** The result is not known yet. Do not say the payment was received, and do not ask for a second signature. */
export const SELLER_PLAN_SETTLEMENT_CHECKING_MESSAGE =
  "vet402 is checking this payment on Base. Do not sign again. The seller plan starts when the payment is confirmed.";

/** Pay POST outcome unclear (HTTP failure, empty body, or inconclusive 2xx). Do not imply charged. */
export const SELLER_PLAN_PAY_STATUS_UNKNOWN_MESSAGE =
  "Payment status unknown. Check status or resend the same payment.";

/** 200 with a grant is complete. "Payment received" is said when charged is true. Without that, the payment is being checked. */
export function sellerPlanBrowserPayResultMessage(body: {
  ok?: boolean;
  charged?: boolean | "unknown";
  error?: string;
  period_end?: string;
}): string {
  if (body.error === "seller_plan_pending" || body.charged === "unknown") {
    return body.charged === true ? SELLER_PLAN_SETTLEMENT_PENDING_MESSAGE : SELLER_PLAN_SETTLEMENT_CHECKING_MESSAGE;
  }
  if (sellerPlanBrowserPaymentSettled(body)) {
    if (typeof body.period_end === "string") {
      return sellerPlanGrantActiveMessage(body.period_end);
    }
    if (body.charged === true) {
      return SELLER_PLAN_SETTLEMENT_PENDING_MESSAGE;
    }
    return sellerPlanGrantAlreadyActiveMessage();
  }
  return SELLER_PLAN_SETTLEMENT_CHECKING_MESSAGE;
}

export function sellerPlanBrowserPayRequestHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(extra);
  headers.set(SELLER_PLAN_BROWSER_PAY_HEADER, "1");
  return headers;
}

function randomNonce(): Hex {
  const buf = new Uint8Array(32);
  crypto.getRandomValues(buf);
  return ("0x" + [...buf].map((b) => b.toString(16).padStart(2, "0")).join("")) as Hex;
}

// eth_signTypedData_v4 hashes the domain with types.EIP712Domain. A wallet that is not told the domain fields
// (MetaMask fills in an empty list) signs over an empty domain, and the server's check then recovers another
// address (signature_does_not_match_from, 2026-12-22). The fields and order follow USDC's own domain.
export const EIP712_DOMAIN_TYPES = [
  { name: "name", type: "string" },
  { name: "version", type: "string" },
  { name: "chainId", type: "uint256" },
  { name: "verifyingContract", type: "address" },
] as const;

const TRANSFER_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

function paymentRequiredFrom402(body: SellerPlan402Body & { x402Version?: number }): BaseUsdcPaymentRequirements {
  const accept = body.accepts?.[0];
  if (!accept || body.x402Version !== 2) throw new Error("payment_required_invalid");
  if (accept.scheme !== "exact" || accept.network !== `eip155:${BASE_CHAIN_ID}`) throw new Error("payment_required_network");
  return accept as BaseUsdcPaymentRequirements;
}

/**
 * Build PAYMENT-SIGNATURE (base64) for POST /api/v1/billing/seller-plan using the wallet's eth_signTypedData_v4.
 * Uses validAfter "0" like the standard @x402/evm client (see tests/eip3009-window-standard-client.test.ts).
 */
export async function signSellerPlanPayment(
  eth: EthProvider,
  account: string,
  paymentRequiredBody: SellerPlan402Body & { x402Version?: number; resource?: unknown },
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<{ header: string; amountAtomic: string }> {
  const accepted = paymentRequiredFrom402(paymentRequiredBody);
  const amountAtomic = accepted.amount;
  if (!accepted.payTo) throw new Error("payment_required_pay_to");
  if (getAddress(accepted.payTo) !== getAddress(SELLER_PLAN_PAY_TO)) throw new Error("payment_required_pay_to");
  if (!/^[1-9]\d*$/.test(amountAtomic) || BigInt(amountAtomic) > BigInt(SELLER_PLAN_MAX_ATOMIC)) {
    throw new Error("payment_required_amount");
  }
  const requestedTimeoutSec =
    typeof accepted.maxTimeoutSeconds === "number" &&
    Number.isInteger(accepted.maxTimeoutSeconds) &&
    accepted.maxTimeoutSeconds > 0
      ? accepted.maxTimeoutSeconds
      : SELLER_PLAN_SIGN_TIMEOUT_DEFAULT_SEC;
  const timeoutSec = Math.min(requestedTimeoutSec, SELLER_PLAN_SIGN_TIMEOUT_MAX_SEC);
  const validBefore = nowSec + timeoutSec;
  const nonce = randomNonce();
  const from = getAddress(account);
  const to = getAddress(accepted.payTo);
  const authorization = {
    from,
    to,
    value: amountAtomic,
    validAfter: "0",
    validBefore: String(validBefore),
    nonce,
  };
  const message = {
    from,
    to,
    value: amountAtomic,
    validAfter: "0",
    validBefore: String(validBefore),
    nonce,
  };
  const typedData = {
    types: { EIP712Domain: EIP712_DOMAIN_TYPES, ...TRANSFER_TYPES },
    domain: {
      name: accepted.extra.name,
      version: accepted.extra.version,
      chainId: BASE_CHAIN_ID,
      verifyingContract: USDC,
    },
    primaryType: "TransferWithAuthorization" as const,
    message,
  };
  const signature = await ethSignTypedDataV4(eth, from, typedData);
  const header = b64json({
    x402Version: 2,
    resource: paymentRequiredBody.resource,
    accepted,
    payload: { signature, authorization },
  });
  return { header, amountAtomic };
}

/** Display amount on the page must match the 402 the server named for that host. */
export function pageAmountMatches402(pageAtomic: string, paymentRequiredBody: SellerPlan402Body): boolean {
  const from402 = amountAtomicFromSellerPlan402(paymentRequiredBody);
  return from402 !== null && sellerPlanAtomicAmountsEqual(from402, pageAtomic);
}

export type SellerPlanGrantStatusBody = {
  host?: string;
  active?: boolean;
  amountAtomic?: string | null;
  error?: string;
};

export const SELLER_PLAN_PROOF_REISSUE_REQUIRED = "seller_plan_proof_reissue_required";

export function sellerPlanProofReissueRequired(
  statusRes: { ok: boolean },
  status: SellerPlanGrantStatusBody,
): boolean {
  return statusRes.ok && status.error === SELLER_PLAN_PROOF_REISSUE_REQUIRED;
}

export type SellerPlanBrowserPayResult =
  | { kind: "active"; periodEnd?: string; message: string }
  | { kind: "settled"; body: { ok?: boolean; charged?: boolean | "unknown"; error?: string; period_end?: string } }
  | { kind: "hold"; charged: boolean | "unknown"; error?: string; message: string; paymentHeader: string }
  | { kind: "error"; message: string };

/** Payment POST may already have charged. The page must not ask for another signature. */
export function sellerPlanBrowserPayHoldsSignature(
  result: SellerPlanBrowserPayResult,
): result is Extract<SellerPlanBrowserPayResult, { kind: "hold" }> {
  return result.kind === "hold";
}

export function sellerPlanPayResponseMayHaveCharged(body: {
  charged?: boolean | "unknown";
  error?: string;
}): boolean {
  return body.charged === true || body.charged === "unknown" || body.error === "seller_plan_pending";
}

/** Server refusal before settle with charged explicitly false (safe to sign again after). */
export const SELLER_PLAN_DEFINITE_PAY_REFUSAL_ERRORS = new Set([
  "authorization_conflict",
  "authorization_window_too_long",
  "amount_below_tier",
  "amount_is_not_the_quote",
  "canceled",
  "contract_wallet_not_supported",
  "expired_unused",
  "facilitator_unavailable",
  "facilitator_unconfigured",
  "host_invalid",
  "host_not_listed",
  "host_not_proven",
  "host_required",
  "payment_already_used",
  "payment_failed",
  "payment_invalid",
  "payment_released",
  "rate_limited",
  "seller_plan_already_paid",
  "seller_plan_payment_open",
  "seller_plan_signature_refused",
  "signature_does_not_match_from",
  "temporarily_unavailable",
  "used_elsewhere",
  "valid_before_too_late",
  "valid_before_too_soon",
  // verify と settle の前に落ちる語（cdp-port の CDP_PRE_BROADCAST_REASONS）。charged:false と組なら、お金は動いていない。
  // 2026-12-22 特命の検収: 残高不足の 402・insufficient_funds・charged:false が「Payment status unknown」になっていた。
  ...CDP_PRE_BROADCAST_REASONS,
]);

export type SellerPlanPayPostBody = {
  error?: string;
  charged?: boolean | "unknown";
  ok?: boolean;
  period_end?: string;
  retry_at?: string;
  /** seller_plan_payment_open の時、前の支払いがまだ確認中なら "checking"。 */
  earlier_payment?: string;
};

/** 持ち主の証明がまだ確かめられていない host。見積もり・証明・支払いのどの段でも同じ文にする。 */
export const SELLER_PLAN_HOST_NOT_PROVEN_MESSAGE =
  "vet402 has not confirmed that this host is yours yet. Publish the proof file and press Confirm proof first.";

/** 証明の確認の段の断り。 */
export function sellerPlanProofConfirmErrorMessage(code: string | undefined): string {
  if (code === "host_not_proven") {
    return "vet402 could not find the proof file on this host yet. Check that it is published at the address shown above, then press Confirm proof again.";
  }
  if (code === "rate_limited" || code === "temporarily_unavailable") return "vet402 is busy. Try again in a minute.";
  return `vet402 could not confirm the proof just now (${code ?? "proof_failed"}).`;
}

/** 見積もりの段の断り。符号だけを画面に出さない。 */
export function sellerPlanQuoteErrorMessage(code: string | undefined): string {
  if (code === "host_not_proven") return SELLER_PLAN_HOST_NOT_PROVEN_MESSAGE;
  if (code === "host_not_listed") return "This host has no listing vet402 can sell a seller plan for.";
  if (code === "rate_limited" || code === "temporarily_unavailable") return "vet402 is busy. Try again in a minute.";
  return `vet402 could not give a price for this host just now (${code ?? "quote_failed"}). Refresh the page and try again.`;
}

/**
 * 断られた支払いを人の言葉で言う。符号だけを画面に出さない（2026-12-22 特命の検収: seller_plan_payment_open が符号のまま出た）。
 * どれも charged:false の断りなので、文は「お金は動いていない」から始める。知らない語は符号を括弧で添える。
 */
export function sellerPlanPayRefusalMessage(body: SellerPlanPayPostBody): string {
  const head = "No payment was taken.";
  const code = body.error ?? "payment_failed";
  if (code === "insufficient_funds" || code === "invalid_exact_evm_insufficient_balance") {
    return `${head} The wallet does not hold enough USDC on Base for this plan. Add USDC on Base and sign again.`;
  }
  if (code === "seller_plan_payment_open") {
    const openHead = "This signature was not charged.";
    const when = typeof body.retry_at === "string" ? ` after ${body.retry_at.replace(/(\.\d{3})?Z$/, "").replace("T", " ")} UTC` : " in a few minutes";
    if (body.earlier_payment === "checking") {
      return `${openHead} An earlier payment for this host is still being checked. If it is yours, send that same PAYMENT-SIGNATURE again to read its result. Otherwise sign a new authorization${when}. This signature will not be charged.`;
    }
    return `${openHead} An earlier payment for this host is not finished yet. If it is yours, send that same PAYMENT-SIGNATURE again to read its result. Otherwise sign a new authorization${when}. This signature will not be charged.`;
  }
  if (code === "contract_wallet_not_supported") return SELLER_PLAN_CONTRACT_WALLET_MESSAGE;
  if (code === "valid_before_too_soon" || code === "expired_unused" || code === "invalid_exact_evm_payload_authorization_valid_before") {
    return `${head} The wallet window stayed open too long and that signature ran out. Sign again.`;
  }
  if (code === "signature_does_not_match_from" || code.startsWith("invalid_exact_evm_") || code === "payment_invalid") {
    return `${head} The wallet signature could not be checked (${code}). Sign again from the same wallet.`;
  }
  if (code === "seller_plan_signature_refused") {
    return `${head} This signature is not used. Send the PAYMENT-SIGNATURE of the earlier payment to read its result. To pay, sign a new authorization.`;
  }
  if (code === "host_not_proven") return `${head} ${SELLER_PLAN_HOST_NOT_PROVEN_MESSAGE}`;
  if (code === "payment_already_used" || code === "used_elsewhere") {
    // この2語は、同じ署名が別の host か vet402 の外で使われたとき。そちらで引かれた可能性があるので「お金は動いていない」と言わない。
    return `This signature was not used for this plan (${code}). Check the wallet history before you sign again.`;
  }
  if (code === "rate_limited" || code === "temporarily_unavailable" || code === "facilitator_unavailable") {
    return `${head} The payment service is busy. Try again in a minute.`;
  }
  return `${head} The payment was refused (${code}).`;
}

/** charged:false and a fixed seller-plan refusal code — not an inconclusive HTTP failure. */
export function sellerPlanPayResponseDefiniteRefusal(body: SellerPlanPayPostBody): boolean {
  if (body.charged !== false) return false;
  const error = body.error;
  return typeof error === "string" && SELLER_PLAN_DEFINITE_PAY_REFUSAL_ERRORS.has(error);
}

type SignPayment = (
  eth: EthProvider,
  account: string,
  paymentRequiredBody: SellerPlan402Body & { x402Version?: number; resource?: unknown },
  nowSec?: number,
) => Promise<{ header: string; amountAtomic: string }>;

function grantPeriodEndShowsActive(payBody: SellerPlanPayPostBody): boolean {
  if (typeof payBody.period_end !== "string") return false;
  return Date.parse(payBody.period_end) > Date.now();
}

function sellerPlanBrowserPayHoldMessage(payBody: SellerPlanPayPostBody): string {
  if (sellerPlanPayResponseMayHaveCharged(payBody)) {
    return sellerPlanBrowserPayResultMessage(payBody);
  }
  return SELLER_PLAN_PAY_STATUS_UNKNOWN_MESSAGE;
}

function sellerPlanBrowserPayHoldCharged(payBody: SellerPlanPayPostBody): boolean | "unknown" {
  if (payBody.charged === true) return true;
  if (payBody.charged === "unknown") return "unknown";
  if (sellerPlanPayResponseMayHaveCharged(payBody)) return true;
  return "unknown";
}

/**
 * Classify a signed pay POST: settled, active, definite refusal (charged:false + known code), or hold everything else.
 */
export function classifySellerPlanBrowserPayPost(
  payRes: { ok: boolean },
  payBody: SellerPlanPayPostBody,
  paymentHeader: string,
): SellerPlanBrowserPayResult {
  if (
    payRes.ok &&
    payBody.charged === false &&
    grantPeriodEndShowsActive(payBody) &&
    (payBody.ok === true || payBody.error === "seller_plan_already_paid")
  ) {
    return {
      kind: "active",
      periodEnd: payBody.period_end,
      message: sellerPlanGrantActiveMessage(payBody.period_end!),
    };
  }
  if (payRes.ok && payBody.error === "seller_plan_already_paid" && typeof payBody.period_end === "string") {
    return {
      kind: "active",
      periodEnd: payBody.period_end,
      message: sellerPlanGrantActiveMessage(payBody.period_end),
    };
  }
  if (payRes.ok && sellerPlanBrowserPaymentSettled(payBody)) {
    return { kind: "settled", body: payBody };
  }
  if (sellerPlanPayResponseDefiniteRefusal(payBody)) {
    return { kind: "error", message: sellerPlanPayRefusalMessage(payBody) };
  }
  return {
    kind: "hold",
    charged: sellerPlanBrowserPayHoldCharged(payBody),
    error: payBody.error,
    message: sellerPlanBrowserPayHoldMessage(payBody),
    paymentHeader,
  };
}

function sellerPlanBrowserPayFromPost(payRes: Response, payBody: SellerPlanPayPostBody, paymentHeader: string): SellerPlanBrowserPayResult {
  return classifySellerPlanBrowserPayPost(payRes, payBody, paymentHeader);
}

/** Resend the same PAYMENT-SIGNATURE after an inconclusive pay POST (no new wallet signature). */
export async function runSellerPlanBrowserResendPayment(input: {
  host: string;
  paymentHeader: string;
  fetchImpl?: typeof fetch;
}): Promise<SellerPlanBrowserPayResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const payRes = await fetchImpl(sellerPlanPayPostUrl(input.host), {
    method: "POST",
    headers: sellerPlanBrowserPayRequestHeaders({ "PAYMENT-SIGNATURE": input.paymentHeader }),
  });
  const payBody = (await payRes.json().catch(() => ({}))) as SellerPlanPayPostBody;
  return sellerPlanBrowserPayFromPost(payRes, payBody, input.paymentHeader);
}

/** Ask the server before any wallet signature. A live grant never calls signPayment. */
export async function runSellerPlanBrowserPay(input: {
  host: string;
  account: string;
  phase: SellerPlanBrowserPhase;
  displayAtomic: string | null;
  proofToken?: string | null;
  fetchImpl?: typeof fetch;
  eth?: EthProvider;
  signPayment?: SignPayment;
  nowSec?: number;
  /** Asked right before the wallet window opens. A sentence stops the payment, null lets it go on. */
  stopBeforeSigning?: () => string | null;
}): Promise<SellerPlanBrowserPayResult> {
  if (!mayRequestPaymentSignature(input.phase)) {
    return { kind: "error", message: "Confirm the proof before vet402 asks for a payment signature." };
  }
  if (!input.displayAtomic || !/^[1-9]\d*$/.test(input.displayAtomic)) {
    return { kind: "error", message: "The quoted price changed or is out of range. Refresh the page and try again." };
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  let statusRes: Response;
  try {
    statusRes = await fetchImpl(sellerPlanGrantStatusUrl(input.host), {
      method: "GET",
      headers: sellerPlanGrantStatusHeaders(input.proofToken),
    });
  } catch {
    return { kind: "error", message: SELLER_PLAN_STATUS_UNKNOWN_MESSAGE };
  }
  const status = (await statusRes.json().catch(() => ({}))) as SellerPlanGrantStatusBody;
  if (!sellerPlanGrantStatusKnown(statusRes, status)) {
    return { kind: "error", message: SELLER_PLAN_STATUS_UNKNOWN_MESSAGE };
  }
  if (status.active === true) {
    return {
      kind: "active",
      message: sellerPlanGrantAlreadyActiveMessage(),
    };
  }
  const quoteRes = await fetchImpl(sellerPlanPayPostUrl(input.host), { method: "POST" });
  const quoteBody = (await quoteRes.json().catch(() => ({}))) as SellerPlan402Body & {
    x402Version?: number;
    resource?: unknown;
    error?: string;
  };
  if (quoteRes.status === 403 && quoteBody.error === "host_not_proven") {
    return { kind: "error", message: SELLER_PLAN_HOST_NOT_PROVEN_MESSAGE };
  }
  if (quoteRes.status !== 402) {
    return { kind: "error", message: sellerPlanQuoteErrorMessage(quoteBody.error) };
  }
  const displayAtomic = input.displayAtomic;
  if (!sellerPlanQuoteSafeToSign(displayAtomic, quoteBody)) {
    return { kind: "error", message: "The quoted price changed or is out of range. Refresh the page and try again." };
  }
  if (!input.eth) return { kind: "error", message: "No browser wallet found (EIP-1193)." };
  const stop = input.stopBeforeSigning?.() ?? null;
  if (stop !== null) return { kind: "error", message: stop };
  const signPayment = input.signPayment ?? signSellerPlanPayment;
  const { header } = await signPayment(input.eth, input.account, quoteBody, input.nowSec ?? serverDateSec(quoteRes) ?? undefined);
  let payRes: Response;
  try {
    payRes = await fetchImpl(sellerPlanPayPostUrl(input.host), {
      method: "POST",
      headers: sellerPlanBrowserPayRequestHeaders({ "PAYMENT-SIGNATURE": header }),
    });
  } catch {
    return {
      kind: "hold",
      charged: "unknown",
      message: SELLER_PLAN_PAY_STATUS_UNKNOWN_MESSAGE,
      paymentHeader: header,
    };
  }
  const payBody = (await payRes.json().catch(() => ({}))) as SellerPlanPayPostBody;
  return sellerPlanBrowserPayFromPost(payRes, payBody, header);
}

/** Test and property harness for pay POST status × JSON without fetch. */
export function sellerPlanBrowserPayFromHttpPost(
  status: number,
  payBody: SellerPlanPayPostBody,
  paymentHeader: string,
): SellerPlanBrowserPayResult {
  const ok = status >= 200 && status < 300;
  return sellerPlanBrowserPayFromPost({ ok, status } as Response, payBody, paymentHeader);
}