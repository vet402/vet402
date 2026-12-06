/**
 * The buyer's receipt for one safePay payment (safePay B2).
 *
 * The receipt binds the transaction, the seller's 402, the answer's status, the sha256 of the answer
 * body and vet402's verdict, and the buyer's own wallet signs it as EIP-712 typed data. vet402 never
 * stores it. A seller can be shown the same receipt.
 *
 * A wallet that cannot sign typed data (no `signTypedData`, or it throws) gets the same `message`
 * with `signature: null` and the reason in `unsigned_reason`.
 *
 * Verification: an EOA signature is checked by recovering the signer. A smart account (ERC-1271) is
 * checked only when the caller passes a client with `readContract` (for example a viem PublicClient),
 * because that needs a chain read. Without that client a contract wallet's receipt is reported as
 * "erc1271_not_checked", not as valid.
 */
export declare const SAFE_PAY_RECEIPT_DOMAIN: {
    readonly name: "vet402 safePay receipt";
    readonly version: "1";
};
export declare const SAFE_PAY_RECEIPT_PRIMARY_TYPE: "SafePayReceipt";
export declare const SAFE_PAY_RECEIPT_TYPES: {
    readonly SafePayReceipt: readonly [{
        readonly name: "resource";
        readonly type: "string";
    }, {
        readonly name: "method";
        readonly type: "string";
    }, {
        readonly name: "network";
        readonly type: "string";
    }, {
        readonly name: "asset";
        readonly type: "string";
    }, {
        readonly name: "payTo";
        readonly type: "string";
    }, {
        readonly name: "amount";
        readonly type: "string";
    }, {
        readonly name: "payer";
        readonly type: "address";
    }, {
        readonly name: "txHash";
        readonly type: "string";
    }, {
        readonly name: "challengeSha256";
        readonly type: "bytes32";
    }, {
        readonly name: "responseStatus";
        readonly type: "uint256";
    }, {
        readonly name: "bodySha256";
        readonly type: "bytes32";
    }, {
        readonly name: "verdict";
        readonly type: "string";
    }, {
        readonly name: "delivered";
        readonly type: "bool";
    }, {
        readonly name: "issuedAt";
        readonly type: "uint256";
    }];
};
/** ERC-1271 `isValidSignature(bytes32,bytes)` returns this value for a valid signature. */
export declare const ERC1271_MAGIC_VALUE = "0x1626ba7e";
export declare const ZERO_BYTES32: string;
export type SafePayReceiptMessage = {
    /** The URL that was paid. */
    resource: string;
    method: string;
    /** CAIP-2 network of the payment, for example "eip155:8453". */
    network: string;
    asset: string;
    payTo: string;
    /** Amount signed, in the asset's smallest unit. */
    amount: string;
    /** The buyer's address. */
    payer: string;
    /** Transaction id the seller named. Empty string when it named none. */
    txHash: string;
    /** sha256 of the seller's `payment-required` header as sent (base64 text). Zero when none was read. */
    challengeSha256: string;
    /** HTTP status of the paid answer. 0 when no answer arrived. */
    responseStatus: number;
    /** sha256 of the paid answer's body bytes. Zero when no body was read. */
    bodySha256: string;
    /** vet402's verdict word for the paid URL ("ALLOW", ...). Empty string when none. */
    verdict: string;
    /** The B1 delivery result. */
    delivered: boolean;
    /** Unix seconds when the receipt was made. */
    issuedAt: number;
};
export type SafePayReceipt = {
    version: 1;
    domain: typeof SAFE_PAY_RECEIPT_DOMAIN;
    primaryType: typeof SAFE_PAY_RECEIPT_PRIMARY_TYPE;
    message: SafePayReceiptMessage;
    /** EIP-712 signature by `message.payer`. Null on an unsigned copy. */
    signature: string | null;
    /** Null when signed. "no_sign_typed_data" or "sign_failed" on an unsigned copy. */
    unsigned_reason: "no_sign_typed_data" | "sign_failed" | null;
    /** The raw 402 header, so anyone can recompute `challengeSha256`. */
    evidence: {
        paymentRequired: string | null;
    };
};
type TypedDataSigner = {
    address?: unknown;
    signTypedData?: unknown;
};
/** sha256 of bytes or UTF-8 text, as 0x-prefixed lower-case hex. Uses Web Crypto (Node 20, browsers, edge). */
export declare function sha256Hex(data: Uint8Array | string): Promise<string>;
/** Sign the receipt with the buyer's wallet, or return an unsigned copy when the wallet cannot sign. */
export declare function signSafePayReceipt(account: TypedDataSigner, message: SafePayReceiptMessage, paymentRequired: string | null): Promise<SafePayReceipt>;
export type SafePayReceiptVerification = {
    valid: boolean;
    /** How it was checked. Null when it was not. */
    method: "ecdsa" | "erc1271" | null;
    /**
     * "ok", or why it is not valid: "unsigned", "malformed", "challenge_hash_mismatch",
     * "signer_mismatch", "erc1271_not_checked", "erc1271_rejected", "viem_unavailable".
     */
    reason: string;
};
export type VerifySafePayReceiptOptions = {
    /**
     * A client that can read a contract, used for ERC-1271 smart accounts. A viem PublicClient works.
     * Without it, only EOA signatures are checked.
     */
    client?: {
        readContract: (args: {
            address: `0x${string}`;
            abi: readonly unknown[];
            functionName: "isValidSignature";
            args: readonly [`0x${string}`, `0x${string}`];
        }) => Promise<unknown>;
    };
};
/**
 * Check a receipt from {@link signSafePayReceipt}. Needs the optional peer dependency `viem`
 * (loaded only when this runs).
 */
export declare function verifySafePayReceipt(receipt: SafePayReceipt, options?: VerifySafePayReceiptOptions): Promise<SafePayReceiptVerification>;
export {};
