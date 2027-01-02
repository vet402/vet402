export type HoldState = "reserved" | "signing" | "committed" | "unknown" | "released";
export type HoldRecord = {
    /** "root" or the id of another hold. */
    parent: string;
    amount_atomic: string;
    state: HoldState;
    created_at_ms: number;
};
export type LedgerRoot = {
    mandate_id: string;
    cap_atomic: string;
    expires_at_ms: number;
};
export type Ledger = {
    v: 1;
    rev: number;
    root: LedgerRoot;
    holds: Record<string, HoldRecord>;
};
export type RevocationFact = "active" | "revoked" | "unavailable";
export type LedgerFacts = {
    now_ms: number;
    revocation: RevocationFact;
};
export type LedgerOp = {
    kind: "open";
    parent: string;
    hold_id: string;
    amount_atomic: string;
} | {
    kind: "release_unstarted";
    hold_id: string;
} | {
    kind: "mark_signing";
    hold_id: string;
} | {
    kind: "commit";
    hold_id: string;
} | {
    kind: "settle_unknown";
    hold_id: string;
};
export type LedgerFailReason = "parent_budget_exceeded" | "child_budget_exceeded" | "amount_invalid" | "hold_id_invalid" | "hold_unknown" | "too_many_holds" | "too_deep" | "hold_exists" | "hold_state_invalid" | "hold_has_children" | "mandate_expired" | "clock_invalid" | "revocation_check_unavailable" | "mandate_revoked" | "budget_uncountable" | "ledger_busy";
export type LedgerOk = {
    ok: true;
    ledger: Ledger;
};
export type LedgerFail = {
    ok: false;
    reason: LedgerFailReason;
    parent_remaining_atomic?: string;
    requested_atomic?: string;
};
export type LedgerResult = LedgerOk | LedgerFail;
export type LedgerStore = {
    read(): Promise<Ledger | null>;
    compareAndSwap(expected_rev: number, next: Ledger): Promise<boolean>;
};
