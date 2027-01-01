import type { ValidatedOneApprovalTerms } from "./types.js";
export declare const PERMIT_SINGLE_PRIMARY_TYPE: "PermitSingle";
export declare const permitSingleTypes: {
    readonly PermitSingle: readonly [{
        readonly name: "details";
        readonly type: "PermitDetails";
    }, {
        readonly name: "spender";
        readonly type: "address";
    }, {
        readonly name: "sigDeadline";
        readonly type: "uint256";
    }];
    readonly PermitDetails: readonly [{
        readonly name: "token";
        readonly type: "address";
    }, {
        readonly name: "amount";
        readonly type: "uint160";
    }, {
        readonly name: "expiration";
        readonly type: "uint48";
    }, {
        readonly name: "nonce";
        readonly type: "uint48";
    }];
};
export type PermitSingleTypedDataMessage = {
    details: {
        token: `0x${string}`;
        amount: bigint;
        expiration: number;
        nonce: number;
    };
    spender: `0x${string}`;
    sigDeadline: bigint;
};
export type PermitTypedDataInput = {
    terms: ValidatedOneApprovalTerms;
    nonce: number;
    /** Nonce stored in Permit2 right now. */
    currentNonce: number;
    /** Highest nonce this owner has signed for this token and spender, or -1 if none. "unknown" is refused. */
    highestSignedNonce: number | "unknown";
    onchainAmount: bigint | "unknown";
    onchainExpirationSec: bigint | "unknown";
    spentUnits: bigint | "unknown";
    nowMs: number;
    /** Until when the signed permit can be sent. At most 15 minutes from now, and never after the terms end. */
    sigDeadlineMs: number;
};
export declare function permitSingleMessage(input: PermitTypedDataInput): PermitSingleTypedDataMessage;
export declare function permitTypedDataDomain(chainId: number): {
    readonly name: "Permit2";
    readonly chainId: number;
    readonly verifyingContract: "0x000000000022D473030F116dDEE9F6B43aC78BA3";
};
export declare function permitTypedData(input: PermitTypedDataInput): {
    readonly types: {
        readonly PermitSingle: readonly [{
            readonly name: "details";
            readonly type: "PermitDetails";
        }, {
            readonly name: "spender";
            readonly type: "address";
        }, {
            readonly name: "sigDeadline";
            readonly type: "uint256";
        }];
        readonly PermitDetails: readonly [{
            readonly name: "token";
            readonly type: "address";
        }, {
            readonly name: "amount";
            readonly type: "uint160";
        }, {
            readonly name: "expiration";
            readonly type: "uint48";
        }, {
            readonly name: "nonce";
            readonly type: "uint48";
        }];
    };
    readonly primaryType: "PermitSingle";
    readonly domain: {
        readonly name: "Permit2";
        readonly chainId: number;
        readonly verifyingContract: "0x000000000022D473030F116dDEE9F6B43aC78BA3";
    };
    readonly message: PermitSingleTypedDataMessage;
};
export declare function permitTypedDataHash(input: PermitTypedDataInput): `0x${string}`;
