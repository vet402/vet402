import { encodeFunctionData, parseAbi } from "viem";
import { PERMIT2_ADDRESS } from "./constants.js";
import type { PlannedCall, ValidatedOneApprovalTerms } from "./types.js";

const PERMIT2_LOCKDOWN_ABI = parseAbi([
  "function lockdown((address token, address spender)[] approvals)",
]);

const PERMIT2_INVALIDATE_ABI = parseAbi([
  "function invalidateNonces(address token, address spender, uint48 newNonce)",
]);

const ERC20_APPROVE_ABI = parseAbi([
  "function approve(address spender, uint256 amount)",
]);

export type RevokeCallsInput = {
  terms: ValidatedOneApprovalTerms;
  /** The nonce in the Permit2 allowance now. */
  currentNonce: number;
};

export type RevokeCallsResult = {
  lockdown: PlannedCall;
  invalidateNonce: PlannedCall;
  clearErc20Approve: PlannedCall;
};

/**
 * The three calls the owner sends to take the permission back.
 * `lockdown` sets the amount to zero and leaves the nonce. A permit that is signed and not sent yet
 * would bring the permission back, so the nonce has to move as well.
 * `clearErc20Approve` also stops every other app that uses Permit2 with this token.
 */
export function revokeCalls(input: RevokeCallsInput): RevokeCallsResult {
  const { terms, currentNonce } = input;
  if (!Number.isSafeInteger(currentNonce) || currentNonce < 0 || currentNonce + 1 >= 2 ** 48) throw new Error("invalid_nonce");
  const lockdownData = encodeFunctionData({
    abi: PERMIT2_LOCKDOWN_ABI,
    functionName: "lockdown",
    args: [[{ token: terms.token, spender: terms.spender }]],
  });
  const invalidateData = encodeFunctionData({
    abi: PERMIT2_INVALIDATE_ABI,
    functionName: "invalidateNonces",
    args: [terms.token, terms.spender, currentNonce + 1],
  });
  const approveZeroData = encodeFunctionData({
    abi: ERC20_APPROVE_ABI,
    functionName: "approve",
    args: [PERMIT2_ADDRESS, 0n],
  });
  return {
    lockdown: { to: PERMIT2_ADDRESS, data: lockdownData },
    invalidateNonce: { to: PERMIT2_ADDRESS, data: invalidateData },
    clearErc20Approve: { to: terms.token, data: approveZeroData },
  };
}
