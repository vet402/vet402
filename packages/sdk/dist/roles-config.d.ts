export declare const ROLES_FILE_VERSION: 1;
export declare const ROLE_NAME_RE: RegExp;
export type RolesPaths = {
    root: string;
    rolesFile: string;
    stopFile: string;
    lockFile: string;
};
export declare function rolesPaths(home: string): RolesPaths;
export type RolesFileFailure = "roles_unreadable" | "roles_invalid" | "roles_missing" | "roles_root_unsafe";
export type LoadedRole = {
    name: string;
    address: string;
    keyFile: string;
    keyInode: {
        dev: number;
        ino: number;
    };
    allowHosts: readonly string[];
    maxPerDayAtomic: bigint;
};
export type LoadedRolesState = {
    machineMaxPerDayAtomic: bigint;
    roles: readonly LoadedRole[];
    rolesByName: ReadonlyMap<string, LoadedRole>;
    stopFileReadable: boolean;
    stopFileValid: boolean;
    stopAll: boolean;
    stoppedRoles: ReadonlySet<string>;
};
export type LoadRolesResult = {
    ok: true;
    state: LoadedRolesState;
} | {
    ok: false;
    code: RolesFileFailure;
};
/** Exact hostname for a role allow list (no wildcards, no trailing dot on input). */
export declare function isRoleAllowHostValid(entry: string): boolean;
export declare function normalizeRoleAllowHost(entry: string): string;
/** Human USD cap such as "0.50" to micro-USD integer. Rejects zero, negative, exponent, overflow. */
export declare function parseHumanUsdToAtomic(raw: string): bigint | null;
export declare function formatUsdFromAtomic(micros: bigint): string;
export declare function parseRolesFileJson(parsed: unknown): {
    machineMaxPerDayAtomic: bigint;
    roles: {
        name: string;
        address: string;
        keyFile: string;
        allowHosts: string[];
        maxPerDayAtomic: bigint;
    }[];
} | null;
export type ParseStopFileResult = {
    ok: true;
    stopAll: boolean;
    stoppedRoles: ReadonlySet<string>;
} | {
    ok: false;
};
/** Plain-text stop file: each line is a role name or `*`. Empty or unknown lines invalidate the file. */
export declare function parseRoleStopText(text: string): ParseStopFileResult;
export declare function loadRoles(paths: RolesPaths): Promise<LoadRolesResult>;
/**
 * Returns a problem code when spending should not proceed, or null when within caps and not stopped.
 * spentTodayRoleAtomic and spentTodayMachineAtomic are the sums already spent on the UTC day utcDayId(nowMs).
 * This function does not read a ledger. Filtering rows to that day is the caller's job.
 */
export declare function rolePolicyProblem(loaded: LoadRolesResult, role: string, host: string, amountAtomic: bigint, spentTodayRoleAtomic: bigint, spentTodayMachineAtomic: bigint, nowMs: number): string | null;
export declare function utcDayId(nowMs: number): string;
/** @internal tests */
export declare function assertKeyFileUsable(path: string, uid: number): Promise<boolean>;
