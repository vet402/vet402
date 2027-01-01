import { hashTypedData } from "viem";
import { MAX_SIG_DEADLINE_MS, PERMIT2_ADDRESS } from "./constants.js";
import { PERMIT2_UNLIMITED, remainingUnits, } from "./permit2-allowance.js";
import { revalidateTerms } from "./terms.js";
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
    const again = revalidateTerms(input.terms, nowMs);
    if (!again.ok)
        throw new Error(again.code);
    if (input.onchainAmount === "unknown" ||
        input.onchainExpirationSec === "unknown" ||
        input.spentUnits === "unknown") {
        throw new Error("unknown_onchain_reads");
    }
    if (input.highestSignedNonce === "unknown")
        throw new Error("unknown_signed_nonce");
    const remaining = remainingUnits(again.terms.totalUnits, input.spentUnits);
    if (remaining === null || remaining <= 0n)
        throw new Error("nothing_remaining");
    if (typeof input.onchainAmount !== "bigint" || input.onchainAmount < 0n)
        throw new Error("unknown_onchain_reads");
    if (input.onchainAmount >= PERMIT2_UNLIMITED)
        throw new Error("permit2_unlimited");
    // Any amount still stored can be pulled until the chain's clock passes its end, and this clock can differ.
    // A permit that lands after that pull would fill it again.
    if (input.onchainAmount > 0n)
        throw new Error("permit_would_overwrite");
    if (!Number.isSafeInteger(input.currentNonce) || input.currentNonce < 0 || input.currentNonce >= 2 ** 48) {
        throw new Error("invalid_nonce");
    }
    if (!Number.isSafeInteger(nonce) || nonce !== input.currentNonce)
        throw new Error("nonce_not_current");
    if (!Number.isSafeInteger(input.highestSignedNonce) || input.highestSignedNonce < -1) {
        throw new Error("invalid_nonce");
    }
    if (input.highestSignedNonce >= input.currentNonce)
        throw new Error("unsent_permit_outstanding");
    if (!Number.isSafeInteger(sigDeadlineMs) ||
        sigDeadlineMs <= nowMs ||
        sigDeadlineMs > nowMs + MAX_SIG_DEADLINE_MS ||
        sigDeadlineMs > again.terms.expiresAtMs) {
        throw new Error("invalid_sig_deadline");
    }
    const expirationSec = Math.floor(again.terms.expiresAtMs / 1000);
    return {
        details: {
            token: again.terms.token,
            amount: remaining,
            expiration: expirationSec,
            nonce,
        },
        spender: again.terms.spender,
        sigDeadline: BigInt(Math.floor(sigDeadlineMs / 1000)),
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
