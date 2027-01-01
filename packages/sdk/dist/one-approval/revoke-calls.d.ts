import type { PlannedCall, ValidatedOneApprovalTerms } from "./types.js";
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
export declare function revokeCalls(input: RevokeCallsInput): RevokeCallsResult;
