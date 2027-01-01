import { encodeFunctionData, parseAbi } from "viem";
import { PERMIT2_ADDRESS } from "./constants.js";
import { PERMIT2_UNLIMITED, clockOk, finiteLiveAmount, remainingUnits } from "./permit2-allowance.js";
import { revalidateTerms } from "./terms.js";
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

/**
 * Build a single exact Permit2 transferFrom pull, or refuse when caps / timing / in-flight disagree.
 */
export function planPull(input: PlanPullInput): PlanPullResult {
  const { terms, nowMs, snapshot } = input;
  const { priceUnits, spentUnits } = snapshot;

  if (!clockOk(nowMs)) return { ok: false, reason: "invalid_now" };
  if (priceUnits <= 0n) return { ok: false, reason: "price_not_positive" };
  if (snapshot.inFlightPayment) return { ok: false, reason: "payment_in_flight" };

  if (spentUnits === "unknown" || spentUnits < 0n) return { ok: false, reason: "unknown_spent" };

  const again = revalidateTerms(terms, nowMs);
  if (!again.ok) return { ok: false, reason: again.code };

  const budgetLeft = remainingUnits(again.terms.totalUnits, spentUnits);
  if (budgetLeft === null) return { ok: false, reason: "unknown_spent" };
  if (priceUnits > budgetLeft) return { ok: false, reason: "over_terms_budget" };

  if (
    snapshot.permit2Amount === "unknown" ||
    snapshot.permit2ExpirationSec === "unknown" ||
    snapshot.erc20AllowanceToPermit2 === "unknown" ||
    snapshot.ownerBalance === "unknown"
  ) {
    return { ok: false, reason: "unknown_onchain_reads" };
  }

  if (nowMs >= again.terms.expiresAtMs) return { ok: false, reason: "terms_expired" };

  if (snapshot.permit2Amount >= PERMIT2_UNLIMITED) {
    return { ok: false, reason: "permit2_unlimited" };
  }
  const live = finiteLiveAmount(snapshot.permit2Amount, snapshot.permit2ExpirationSec, nowMs);
  if (live === null) return { ok: false, reason: "permit2_not_live" };
  if (live > budgetLeft) return { ok: false, reason: "permit2_amount_above_terms" };
  if (live < priceUnits) return { ok: false, reason: "permit2_amount_insufficient" };
  if (snapshot.erc20AllowanceToPermit2 < priceUnits) return { ok: false, reason: "erc20_allowance_insufficient" };
  if (snapshot.ownerBalance < priceUnits) return { ok: false, reason: "owner_balance_insufficient" };

  const data = encodeFunctionData({
    abi: PERMIT2_TRANSFER_ABI,
    functionName: "transferFrom",
    args: [again.terms.owner, again.terms.spender, priceUnits, again.terms.token],
  });

  return {
    ok: true,
    call: { from: again.terms.spender, to: PERMIT2_ADDRESS, data },
  };
}