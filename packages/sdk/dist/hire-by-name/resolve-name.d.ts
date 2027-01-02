import { type Binding, type Offer } from "./lock.js";
export type ParseNameFailReason = "name_not_canonical" | "name_case_mismatch" | "name_unbound";
export type ResolveNameFailReason = ParseNameFailReason | "name_not_exact" | "name_chain_mismatch" | "name_not_payable" | "name_ambiguous" | "payee_mismatch" | "offer_invalid";
export type Seen = {
    registered: Offer[];
    live: Offer | null;
};
export declare function parseName(raw: unknown): {
    ok: true;
    kind: "host" | "erc8004";
    canonical_id: string;
} | {
    ok: false;
    reason: ParseNameFailReason;
};
export declare function resolveName(raw: unknown, seen: Seen): {
    ok: true;
    binding: Binding;
} | {
    ok: false;
    reason: ResolveNameFailReason;
};
/** Text a seller wrote, for a person to read. It never reaches the binding. */
export declare function describeForHuman(text: unknown): {
    untrusted_text: {
        name: string | null;
        description: string | null;
    };
};
