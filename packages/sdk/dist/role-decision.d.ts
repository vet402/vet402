export type RoleDecisionAction = "buy" | "skip";
export type ValueUnit = "usd_atomic" | "count" | "ratio_0_1" | "unix_ms" | "calendar_date";
export type ValueOp = {
    kind: "diff";
    minuend: string;
    subtrahend: string;
} | {
    kind: "ratio";
    numerator: string;
    denominator: string;
} | {
    kind: "sum";
    pointers: readonly string[];
} | {
    kind: "count";
    pointer: string;
};
export type ValueSpec = {
    source: string;
    pointer: string;
    unit: ValueUnit;
    op?: ValueOp;
};
export type RoleDecisionQuote = {
    amount_atomic: string;
    asset: string;
    network: string;
    pay_to: string;
    url: string;
};
export type RoleDecisionReason = {
    text: string;
    values: Record<string, ValueSpec>;
};
export type RoleDecision = {
    role: string;
    action: RoleDecisionAction;
    resource_url: string;
    reasons: RoleDecisionReason[];
    quote: RoleDecisionQuote;
};
export type SourceBlob = {
    sha256: string;
    bytes: Uint8Array;
};
export type Quote402 = {
    amount_atomic: string;
    asset: string;
    network: string;
    pay_to: string;
};
export type FilledRoleDecisionReason = RoleDecisionReason & {
    filled_text: string;
};
export type FilledRoleDecision = Omit<RoleDecision, "reasons"> & {
    reasons: FilledRoleDecisionReason[];
};
export type ProjectPublicInput = {
    role: string;
    action: RoleDecisionAction;
    host: string;
    pathname: string;
    amount_atomic: string;
    decision_sha256: string;
    recorded_at_ms: number;
    tx_ref: string;
};
export type ProjectPublicRow = ProjectPublicInput;
export type ParseDecisionResult = {
    ok: true;
    decision: RoleDecision;
} | {
    ok: false;
    reasons: readonly string[];
};
export type FillDecisionResult = {
    ok: true;
    decision: FilledRoleDecision;
    decision_sha256: string;
} | {
    ok: false;
    reasons: readonly string[];
};
export type CheckDecisionResult = {
    ok: true;
    decision: FilledRoleDecision;
    decision_sha256: string;
} | {
    ok: false;
    reasons: readonly string[];
};
export declare function parseDecision(raw: unknown): ParseDecisionResult;
/** JCS (role-decision) then SHA-256 hex; shared by filled decisions and scored-buyer forecasts. */
export declare function jcsSha256Hex(value: unknown): string;
export declare function projectPublic(input: ProjectPublicInput): ProjectPublicRow;
/** @internal shared with quote-check, not in the package exports */
export declare function extractSurfaceNumbers(text: string): string[];
export declare function fillDecision(input: {
    decision: RoleDecision;
    sources: readonly SourceBlob[];
    quote402: Quote402;
}): FillDecisionResult;
export declare function checkDecision(input: {
    decision: unknown;
    roleNames: readonly string[];
    allowHosts: readonly string[];
    sources: readonly SourceBlob[];
    quote402: Quote402;
}): CheckDecisionResult;
/** @internal exported for tests */
export declare function __testOnlyRoundTripDisplay(doc: unknown, spec: ValueSpec): {
    display: string;
} | null;
/** @internal parse filled display back to atomic for property tests */
export declare function __testOnlyParseUsdAtomicDisplay(display: string): bigint | null;
