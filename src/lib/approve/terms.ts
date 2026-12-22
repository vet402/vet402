import { canonicalNetwork, pinnedAssetFor, usdAtomic } from "@/lib/diagnose/assets";
import type { ParsedAccept } from "@/lib/diagnose/parse";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import {
  matchDeclaredPayTerms,
  normalizeAccept,
  TERMS_BASE_NETWORK,
  type TermsAccept,
} from "../../../packages/sdk/src/terms-match";
import { APPROVAL_MAX_AMOUNT_ATOMIC, APPROVAL_NETWORK } from "./constants";
import { usdNumberToAtomicFloor } from "./user-cap";

export type ApprovalTermsOk = {
  accept: TermsAccept;
  amount: string;
  payTo: string;
  asset: string;
  network: string;
  resource: Record<string, unknown> | null;
  x402Version: 1 | 2;
};

export type ApprovalTermsRefusal = {
  reason: string;
  codes: string[];
};

function ledgerAmountForAccept(accept: TermsAccept): string | null {
  const pin = pinnedAssetFor(accept.network, accept.asset);
  if (!pin) return null;
  const usd = usdAtomic(accept.amount, pin.decimals);
  return usd;
}

export function pickBaseAcceptFromParsed(accepts: ParsedAccept[]): TermsAccept | null {
  for (const row of accepts) {
    if (canonicalNetwork(row.network) !== APPROVAL_NETWORK) continue;
    const normalized = normalizeAccept({
      scheme: row.scheme,
      network: row.network,
      amount: row.amount,
      asset: row.asset,
      payTo: row.payTo,
      extra: row.extra ?? undefined,
    });
    if (normalized && normalized.network === TERMS_BASE_NETWORK) return normalized;
  }
  return null;
}

export function termsFromLiveAndCheck(
  seller: CheckSellerOutput,
  accept: TermsAccept,
  x402Version: 1 | 2,
  resource: Record<string, unknown> | null,
): ApprovalTermsOk | ApprovalTermsRefusal {
  if (seller.not_in_catalog) {
    return { reason: "This URL is not in the vet402 catalog.", codes: ["not_in_catalog"] };
  }
  if (seller.recommendation !== "ALLOW") {
    return {
      reason: `vet402 recommendation is ${seller.recommendation ?? "unknown"}, not ALLOW.`,
      codes: ["recommendation_not_allow"],
    };
  }
  const mismatch = matchDeclaredPayTerms(seller as Parameters<typeof matchDeclaredPayTerms>[0], accept, { network: accept.network }, true);
  if (mismatch !== null && mismatch.length > 0) {
    return {
      reason: `Live 402 terms do not match vet402 verified purchase terms (${mismatch.join(", ")}).`,
      codes: mismatch,
    };
  }
  const ledger = ledgerAmountForAccept(accept);
  if (ledger === null) {
    return { reason: "Live 402 amount is not a pinned USDC accept on Base.", codes: ["evidence_unavailable"] };
  }
  if (BigInt(ledger) > BigInt(APPROVAL_MAX_AMOUNT_ATOMIC)) {
    return { reason: "Amount is above the per-request approval cap.", codes: ["amount_above_cap"] };
  }
  return {
    accept,
    amount: accept.amount,
    payTo: accept.payTo,
    asset: accept.asset,
    network: accept.network,
    resource,
    x402Version,
  };
}

export function withinOptionalMaxUsd(amountLedger: string, maxUsd: number | undefined): boolean {
  if (maxUsd === undefined) return true;
  if (!Number.isFinite(maxUsd) || maxUsd <= 0) return false;
  const cap = usdNumberToAtomicFloor(Math.min(maxUsd, 5));
  return BigInt(amountLedger) <= cap;
}