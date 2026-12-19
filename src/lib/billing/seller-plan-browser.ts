// Browser seller-plan flow: parse 402, Base gate, EIP-3009 PAYMENT-SIGNATURE (x402 v2).
// Wallet signing uses the same eth_signTypedData_v4 shape as ApproveWallet.
import { getAddress, type Hex } from "viem";

import {
  BASE_USDC_EIP712_NAME,
  BASE_USDC_EIP712_VERSION,
} from "@/lib/observatory/x402-payer";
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

export type SellerPlanBrowserPhase = "idle" | "issued" | "proven";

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
      name: BASE_USDC_EIP712_NAME,
      version: BASE_USDC_EIP712_VERSION,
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