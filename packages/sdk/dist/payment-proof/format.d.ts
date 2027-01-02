type Hex = `0x${string}`;
export type FieldName = "amount" | "asset" | "network" | "pay_to" | "resource" | "tx_hash" | "tx_time";
export type Field = {
    mode: "shown";
    value: string;
    salt: string;
} | {
    mode: "hidden";
    commitment: Hex;
};
export type PaymentProof = {
    type: "payment_proof.v1";
    proof_nonce: Hex;
    audience: string;
    not_before: number;
    not_after: number;
    /** Where the payer publishes revoked proofs. Null when this proof can only run out. */
    revocation_locator: string | null;
    fields: Partial<Record<FieldName, Field>>;
    signature: Hex;
};
/** The proofs a payer took back on one network. */
export type RevocationList = {
    type: "payment_proof_revocations.v1";
    network: string;
    locator: string;
    epoch: number;
    issued_at: number;
    expires_at: number;
    revoked: Hex[];
    signature: Hex;
};
/** In the order that the root is made in. */
export declare const FIELDS: readonly FieldName[];
export declare const MAX_PROOF_BYTES = 8192;
export declare const MAX_REVOKED = 10000;
/** Each reads one field into the form that is signed and compared, or null. */
export declare const READ: Record<FieldName, (v: string) => string | null>;
export declare const commitmentOf: (name: FieldName, value: string, salt: string) => Hex;
/** One hash over every field that the proof has, and how it is given. */
export declare const rootOf: (fields: readonly (readonly [FieldName, Field["mode"], Hex])[]) => Hex;
export declare const isHex32: (v: unknown) => v is Hex;
export declare const isAudience: (v: unknown) => v is string;
export declare function isLocator(v: unknown): v is string;
/** Without a list to ask, a proof runs out after 15 minutes. With one, after 30 days. */
export declare const isProofWindow: (from: unknown, to: unknown, locator: string | null) => boolean;
export declare const isListWindow: (from: unknown, to: unknown) => boolean;
export declare const isEpoch: (v: unknown) => v is number;
/** What the payer's wallet signs. It gives no one a right to move money. */
export declare const proofTypedData: (p: Omit<PaymentProof, "signature" | "type" | "fields">, network: string, root: Hex) => {
    readonly domain: {
        readonly name: "Vet402PaymentProof";
        readonly version: "1";
        readonly chainId: number;
        readonly verifyingContract: "0x0000000000000000000000000000000000000000";
    };
    readonly types: {
        readonly PaymentProof: readonly [{
            readonly name: "statement";
            readonly type: "string";
        }, {
            readonly name: "proof_nonce";
            readonly type: "bytes32";
        }, {
            readonly name: "audience";
            readonly type: "string";
        }, {
            readonly name: "not_before";
            readonly type: "uint256";
        }, {
            readonly name: "not_after";
            readonly type: "uint256";
        }, {
            readonly name: "field_root";
            readonly type: "bytes32";
        }, {
            readonly name: "revocation_locator";
            readonly type: "string";
        }];
    };
    readonly primaryType: "PaymentProof";
    readonly message: {
        readonly statement: "vet402.payment_proof.v1.disclose_only";
        readonly proof_nonce: `0x${string}`;
        readonly audience: string;
        readonly not_before: bigint;
        readonly not_after: bigint;
        readonly field_root: `0x${string}`;
        readonly revocation_locator: string;
    };
};
export declare const listTypedData: (l: Omit<RevocationList, "signature" | "type">) => {
    readonly domain: {
        readonly name: "Vet402PaymentProof";
        readonly version: "1";
        readonly chainId: number;
        readonly verifyingContract: "0x0000000000000000000000000000000000000000";
    };
    readonly types: {
        readonly RevocationList: readonly [{
            readonly name: "statement";
            readonly type: "string";
        }, {
            readonly name: "epoch";
            readonly type: "uint256";
        }, {
            readonly name: "issued_at";
            readonly type: "uint256";
        }, {
            readonly name: "expires_at";
            readonly type: "uint256";
        }, {
            readonly name: "locator";
            readonly type: "string";
        }, {
            readonly name: "revoked_root";
            readonly type: "bytes32";
        }];
    };
    readonly primaryType: "RevocationList";
    readonly message: {
        readonly statement: "vet402.payment_proof_revocations.v1.publish_only";
        readonly epoch: bigint;
        readonly issued_at: bigint;
        readonly expires_at: bigint;
        readonly locator: string;
        readonly revoked_root: `0x${string}`;
    };
};
export {};
