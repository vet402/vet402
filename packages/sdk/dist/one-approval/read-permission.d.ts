import type { ReadPermissionResult, ValidatedOneApprovalTerms } from "./types.js";
export type AllowanceReadResult = {
    ok: true;
    amount: bigint;
    expiration: bigint;
    nonce: bigint;
} | {
    ok: false;
};
export type PermissionReaders = {
    readPermit2Allowance: (owner: `0x${string}`, token: `0x${string}`, spender: `0x${string}`) => Promise<AllowanceReadResult>;
    readErc20AllowanceToPermit2: (owner: `0x${string}`, token: `0x${string}`) => Promise<{
        ok: true;
        amount: bigint;
    } | {
        ok: false;
    }>;
    readOwnerBalance: (owner: `0x${string}`, token: `0x${string}`) => Promise<{
        ok: true;
        amount: bigint;
    } | {
        ok: false;
    }>;
};
export type ReadPermissionInput = {
    terms: ValidatedOneApprovalTerms;
    neededUnits: bigint;
    spentUnits: bigint | "unknown";
    nowMs: number;
    readers: PermissionReaders;
};
export declare function readPermission(input: ReadPermissionInput): Promise<ReadPermissionResult>;
