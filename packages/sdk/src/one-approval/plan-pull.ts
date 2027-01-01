import { encodeFunctionData, parseAbi } from "viem";
import { PERMIT2_ADDRESS } from "./constants.js";
import type { PlannedCall, ValidatedOneApprovalTerms } from "./types.js";

const PERMIT2_TRANSFER_ABI = parseAbi([
  "function transferFrom(address from, address to, uint160 amount, address token)",
]);

export type PlanPullSnapshot = {
  priceUnits: bigint;
  /** What the ledger says was pulled under these terms, with every pull that is not known to have failed. */
  spentUnits: bigint | "unknown";
  permit2Amount: bigint | "unknown";
  permit2ExpirationSec: bigint | "unknown";
  erc20AllowanceToPermit2: bigint | "unknown";
  ownerBalance: bigint | "unknown";
  inFlightPayment: boolean;
};

export type PlanPullResult =
  | { ok: true; call: PlannedCall }
  | { ok: false; reason: string };

export type PlanPullInput = {
  terms: ValidatedOneApprovalTerms;
  nowMs: number;
  snapshot: PlanPullSnapshot;
};

function permit2Live(amount: bigint, expirationSec: bigint, nowMs: number): boolean {
  if (nowMs >= Number(expirationSec) * 1000) return false;
  return amount > 0n;
}

/**
 * Build a single exact Permit2 transferFrom pull, or refuse when caps / timing / in-flight disagree.
 */
export function planPull(input: PlanPullInput): PlanPullResult {
  const { terms, nowMs, snapshot } = input;
  const { priceUnits, spentUnits } = snapshot;

  if (!Number.isSafeInteger(nowMs)) return { ok: false, reason: "invalid_now" };
  if (priceUnits <= 0n) return { ok: false, reason: "price_not_positive" };
  if (snapshot.inFlightPayment) return { ok: false, reason: "payment_in_flight" };

  if (spentUnits === "unknown" || spentUnits < 0n) return { ok: false, reason: "unknown_spent" };
  const budgetLeft = terms.totalUnits - spentUnits;
  if (priceUnits > budgetLeft) return { ok: false, reason: "over_terms_budget" };

  if (
    snapshot.permit2Amount === "unknown" ||
    snapshot.permit2ExpirationSec === "unknown" ||
    snapshot.erc20AllowanceToPermit2 === "unknown" ||
    snapshot.ownerBalance === "unknown"
  ) {
    return { ok: false, reason: "unknown_onchain_reads" };
  }

  if (nowMs >= terms.expiresAtMs) return { ok: false, reason: "terms_expired" };
  if (!permit2Live(snapshot.permit2Amount, snapshot.permit2ExpirationSec, nowMs)) {
    return { ok: false, reason: "permit2_not_live" };
  }
  if (snapshot.permit2Amount < priceUnits) return { ok: false, reason: "permit2_amount_insufficient" };
  if (snapshot.erc20AllowanceToPermit2 < priceUnits) return { ok: false, reason: "erc20_allowance_insufficient" };
  if (snapshot.ownerBalance < priceUnits) return { ok: false, reason: "owner_balance_insufficient" };

  const data = encodeFunctionData({
    abi: PERMIT2_TRANSFER_ABI,
    functionName: "transferFrom",
    args: [terms.owner, terms.spender, priceUnits, terms.token],
  });

  return {
    ok: true,
    call: { to: PERMIT2_ADDRESS, data },
  };
}
