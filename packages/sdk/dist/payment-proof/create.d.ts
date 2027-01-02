import { listTypedData, proofTypedData } from "./format.js";
import type { FieldName, PaymentProof, RevocationList } from "./format.js";
export type ProofInput = {
    audience: string;
    not_before: number;
    not_after: number;
    revocation_locator: string | null;
    /** Leave `resource` out to say nothing about it. The network and the transaction are always shown. */
    fields: Record<Exclude<FieldName, "resource">, {
        value: string;
        hide?: boolean;
    }> & {
        resource?: {
            value: string;
            hide?: boolean;
        };
    };
};
export type CreatedProof = {
    ok: true;
    /** The payer's wallet signs this. Then add the signature to `unsigned`. */
    typed_data: ReturnType<typeof proofTypedData>;
    unsigned: Omit<PaymentProof, "signature">;
    /** Hidden values and their salts. Keep them, and do not send them with the proof. */
    kept: Partial<Record<FieldName, {
        value: string;
        salt: string;
    }>>;
};
type Refused = {
    ok: false;
    reason: "invalid_input";
};
/** Takes no key and signs nothing. */
export declare function createPaymentProof(input: ProofInput): CreatedProof | Refused;
/** The next list of a payer. Raise `epoch` each time, and keep every proof in it until that proof has run out. */
export declare function createRevocationList(input: Omit<RevocationList, "type" | "signature">): {
    ok: true;
    typed_data: ReturnType<typeof listTypedData>;
    unsigned: Omit<RevocationList, "signature">;
} | Refused;
export {};
