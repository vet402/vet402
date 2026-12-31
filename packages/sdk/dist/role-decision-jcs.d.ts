/**
 * RFC 8785 JSON Canonicalization Scheme (minimal, for role-decision hashing only).
 */
export declare class RoleDecisionJcsError extends Error {
    constructor(message: string);
}
export declare function roleDecisionJcsSerialize(value: unknown): string;
