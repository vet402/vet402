import type { FieldName } from "./format.js";
/** What the reader of the proof saw on the chain. `transfers` are the token movements inside the transaction. */
export type ChainFacts = {
    network: string;
    hash: string;
    success: boolean;
    time: number;
    transfers: {
        asset: string;
        from: string;
        to: string;
        amount: string;
    }[];
};
export type VerifyOptions = {
    /** Seconds. */
    now: number;
    /** The reader's own name, as it was given to the payer. */
    audience: string;
    chain: ChainFacts | null;
    /** Read from the proof's `revocation_locator` just before. */
    revocation_list: unknown;
    /** The highest epoch seen from this payer before, or null. */
    known_epoch: number | null;
};
export type VerifyReason = "invalid_input" | "invalid_signature" | "audience_mismatch" | "not_yet_valid" | "proof_expired" | "revoked" | "revocation_unreadable" | "revocation_list_stale" | "chain_not_provided" | "chain_unreadable" | "chain_not_settled" | "chain_mismatch";
export type VerifyResult = {
    ok: true;
    payer: string;
    shown: Partial<Record<FieldName, string>>;
    hidden: FieldName[];
    not_stated: FieldName[];
    list_epoch: number | null;
} | {
    ok: false;
    reason: VerifyReason;
};
/**
 * Says whether a wallet signed this proof for this reader, whether the proof is still good, and whether that wallet paid in
 * the transaction. It reads nothing by itself: the time, the revocation list and the chain facts are given to it.
 * A hidden field is listed in `hidden` and is not compared with the chain.
 */
export declare function verifyPaymentProof(raw: unknown, options: VerifyOptions): Promise<VerifyResult>;
