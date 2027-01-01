import { encodeFunctionData, parseAbi } from "viem";
import { PERMIT2_ADDRESS } from "./constants.js";
import { MAX_NONCE_JUMP } from "./permit2-allowance.js";
import { revalidateTerms } from "./terms.js";
import type { PlannedCall, ValidatedOneApprovalTerms } from "./types.js";

const PERMIT2_REVOKE_ABI = parseAbi([
  "function lockdown((address token, address spender)[] approvals)",
  "function invalidateNonces(address token, address spender, uint48 newNonce)",
]);

export type NextRevokeStepInput = {
  terms: ValidatedOneApprovalTerms;
  /** Nonce and amount stored in Permit2 right now. */
  currentNonce: number | "unknown";
  onchainAmount: bigint | "unknown";
  /** Highest nonce this owner has signed for this token and spender, -1 when none. */
  highestSignedNonce: number | "unknown";
};

export type NextRevokeStepResult =
  | { kind: "call"; call: PlannedCall; why: string }
  | { kind: "done"; why: string }
  | { kind: "unreadable"; why: string };

function nonceOk(n: number, lowest: number): boolean {
  return Number.isSafeInteger(n) && n >= lowest && n < 2 ** 48;
}

/**
 * The next transaction of the owner on the way to no permission. Send it, wait for the result, read the
 * chain again and ask again, until the answer is `done`. A step that reverted is fine: a permit that
 * lands first moves the nonce, and the next answer is lockdown.
 *
 * It takes no clock. An owner can revoke after the terms end and with a broken clock.
 */
export function nextRevokeStep(input: NextRevokeStepInput): NextRevokeStepResult {
  // Only the addresses matter here, so the terms are read as of just before they end.
  const again = revalidateTerms(input.terms, input.terms.expires_at_ms - 2000);
  if (!again.ok) throw new Error(again.code);
  const { owner, token, spender } = again.terms;
  const { currentNonce, highestSignedNonce, onchainAmount } = input;
  const call = (data: `0x${string}`, why: string): NextRevokeStepResult => ({
    kind: "call",
    call: { from: owner, to: PERMIT2_ADDRESS, data },
    why,
  });
  const lockdown = (why: string) =>
    call(encodeFunctionData({ abi: PERMIT2_REVOKE_ABI, functionName: "lockdown", args: [[{ token, spender }]] }), why);

  const nonces =
    currentNonce !== "unknown" &&
    highestSignedNonce !== "unknown" &&
    nonceOk(currentNonce, 0) &&
    nonceOk(highestSignedNonce, -1)
      ? { current: currentNonce, signed: highestSignedNonce }
      : null;

  if (nonces && nonces.signed >= nonces.current) {
    // Permit2 refuses a jump over 65535. A permit signed for the landing nonce dies in the next step.
    const target = Math.min(nonces.signed + 1, nonces.current + MAX_NONCE_JUMP);
    return call(
      encodeFunctionData({ abi: PERMIT2_REVOKE_ABI, functionName: "invalidateNonces", args: [token, spender, target] }),
      "A signed permit has not been used. This makes it unusable.",
    );
  }
  if (typeof onchainAmount !== "bigint" || onchainAmount < 0n) {
    return { kind: "unreadable", why: "The Permit2 amount could not be read." };
  }
  if (onchainAmount > 0n) {
    // Also when the signed permits are unreadable. Such a permit can land with or without this step, so waiting
    // only leaves the amount open. The answer after it is `unreadable`, never `done`.
    return lockdown(
      nonces
        ? "The spender can still pull. This sets the amount to zero."
        : "The spender can still pull. This sets the amount to zero. The record of signed permits could not be read, so read it and ask again.",
    );
  }
  if (!nonces) {
    return {
      kind: "unreadable",
      why: "The amount is zero, but the record of signed permits could not be read, so an unused permit may still restore it.",
    };
  }
  return {
    kind: "done",
    why: "The amount is zero and no signed permit is left unused. The approval of the token to Permit2 itself stays.",
  };
}
