import { type Binding } from "./lock.js";
import { type Seen } from "./resolve-name.js";
import type { LedgerFacts, LedgerFail, LedgerStore } from "./types.js";
/** Names the request and the locked payee, so a hold cannot be used for another binding. Null when an input is not usable. */
export declare function holdIdForBinding(parent: unknown, requestId: unknown, contentHash: unknown): string | null;
type OpenArgs = {
    store: LedgerStore;
    parent: string;
    request_id: string;
    amount_atomic: string;
    name: unknown;
    seen: Seen;
};
type OpenFail = {
    ok: false;
    reason: string;
    signed: false;
} & Pick<LedgerFail, "parent_remaining_atomic" | "requested_atomic">;
/** Locks one payee for a name, then takes the amount out of the parent. It signs nothing. */
export declare function openSubcontract(args: OpenArgs, facts: LedgerFacts): Promise<{
    ok: true;
    binding: Binding;
    hold_id: string;
} | OpenFail>;
type SignArgs = {
    store: LedgerStore;
    parent: string;
    request_id: string;
    hold_id: string;
    binding: Binding;
    live: unknown;
};
/** Sign only on `ok: true`, to `binding.pay_to`, and for no more than `amount_atomic`. */
export declare function beforeSigning(args: SignArgs, facts: LedgerFacts): Promise<{
    ok: true;
    binding: Binding;
    amount_atomic: string;
} | {
    ok: false;
    reason: string;
    signed: false;
    released: boolean;
}>;
export {};
