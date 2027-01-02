import type { PlannedCall, ValidatedOneApprovalTerms } from "./types.js";
export type NextRevokeStepInput = {
    terms: ValidatedOneApprovalTerms;
    /** Nonce and amount stored in Permit2 right now. */
    currentNonce: number | "unknown";
    onchainAmount: bigint | "unknown";
    /** Highest nonce this owner has signed for this token and spender, -1 when none. */
    highestSignedNonce: number | "unknown";
};
export type NextRevokeStepResult = {
    kind: "call";
    call: PlannedCall;
    why: string;
} | {
    kind: "done";
    why: string;
} | {
    kind: "unreadable";
    why: string;
};
/**
 * The next transaction of the owner on the way to no permission. Send it, wait for the result, read the
 * chain again and ask again, until the answer is `done`. A step that reverted is fine: a permit that
 * lands first moves the nonce, and the next answer is lockdown.
 *
 * It takes no clock. An owner can revoke after the terms end and with a broken clock.
 */
export declare function nextRevokeStep(input: NextRevokeStepInput): NextRevokeStepResult;
