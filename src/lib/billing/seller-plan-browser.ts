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
import {
  SELLER_PLAN_PATH,
  SELLER_PLAN_PROOF_CONFIRM_PATH,
  SELLER_PLAN_PROOF_PATH,
  SELLER_PLAN_PAY_TO,
  SELLER_PLAN_TIER_299,
  sellerPlanWellKnownUrl,
} from "@/lib/billing/seller-plan-terms";
import type { EthProvider } from "@/lib/wallet/eip1193";
import { ethSignTypedDataV4 } from "@/lib/wallet/eip1193";

export const SELLER_PLAN_FUNNEL_EVENTS = {
  proofIssued: "seller_plan_proof_issued",
  proofConfirmed: "seller_plan_proof_confirmed",
  paid: "seller_plan_paid",
} as const;

export type SellerPlanBrowserPhase = "idle" | "issued" | "proven" | "paid";

/** Matches seller-plan-core SELLER_PLAN_BROWSER_PAY_HEADER. */
export const SELLER_PLAN_BROWSER_PAY_HEADER = "x-vet402-seller-plan-browser";

export type SellerPlanBrowserPhaseAction = "issue_proof" | "confirm_proof" | "pay_settled";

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

export function sellerPlanPayPostUrl(host: string): string {
  return `${SELLER_PLAN_PATH}?host=${encodeURIComponent(host)}`;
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
  if (chainId === null) return "vet402 could not read the wallet chain. Switch to Base before signing.";
  return `This payment is on Base (chain id ${BASE_CHAIN_ID}). The wallet is on chain id ${chainId}. Switch to Base before signing.`;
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
  if (body.error === "seller_plan_already_paid" && body.ok === true) return true;
  if (body.ok === true) return true;
  if (body.charged === true) return true;
  return false;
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

const TRANSFER_TYPES = {
  EIP712Domain: [
    { name: "name", type: "string" },
    { name: "version", type: "string" },
    { name: "chainId", type: "uint256" },
    { name: "verifyingContract", type: "address" },
  ],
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
  const validBefore = nowSec + (accepted.maxTimeoutSeconds ?? 3600);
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
    types: TRANSFER_TYPES,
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
  return from402 !== null && from402 === pageAtomic;
}