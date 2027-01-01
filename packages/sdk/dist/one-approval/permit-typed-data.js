import { hashTypedData } from "viem";
import { MAX_SIG_DEADLINE_MS, PERMIT2_ADDRESS } from "./constants.js";
export const PERMIT_SINGLE_PRIMARY_TYPE = "PermitSingle";
export const permitSingleTypes = {
    PermitSingle: [
        { name: "details", type: "PermitDetails" },
        { name: "spender", type: "address" },
        { name: "sigDeadline", type: "uint256" },
    ],
    PermitDetails: [
        { name: "token", type: "address" },
        { name: "amount", type: "uint160" },
        { name: "expiration", type: "uint48" },
        { name: "nonce", type: "uint48" },
    ],
};
export function permitSingleMessage(input) {
    const { nonce, nowMs, sigDeadlineMs } = input;
    if (!Number.isSafeInteger(nonce) || nonce < 0 || nonce >= 2 ** 48)
        throw new Error("invalid_nonce");
    if (!Number.isSafeInteger(nowMs) ||
        !Number.isSafeInteger(sigDeadlineMs) ||
        sigDeadlineMs <= nowMs ||
        sigDeadlineMs > nowMs + MAX_SIG_DEADLINE_MS ||
        sigDeadlineMs > input.terms.expiresAtMs) {
        throw new Error("invalid_sig_deadline");
    }
    const expirationSec = Math.floor(input.terms.expiresAtMs / 1000);
    const sigDeadlineSec = BigInt(Math.floor(sigDeadlineMs / 1000));
    return {
        details: {
            token: input.terms.token,
            amount: input.terms.totalUnits,
            expiration: expirationSec,
            nonce: input.nonce,
        },
        spender: input.terms.spender,
        sigDeadline: sigDeadlineSec,
    };
}
export function permitTypedDataDomain(chainId) {
    return {
        name: "Permit2",
        chainId,
        verifyingContract: PERMIT2_ADDRESS,
    };
}
export function permitTypedData(input) {
    const chainId = input.terms.chain_id;
    return {
        types: permitSingleTypes,
        primaryType: PERMIT_SINGLE_PRIMARY_TYPE,
        domain: permitTypedDataDomain(chainId),
        message: permitSingleMessage(input),
    };
}
export function permitTypedDataHash(input) {
    const message = permitSingleMessage(input);
    return hashTypedData({
        domain: permitTypedDataDomain(input.terms.chain_id),
        types: permitSingleTypes,
        primaryType: PERMIT_SINGLE_PRIMARY_TYPE,
        message,
    });
}
