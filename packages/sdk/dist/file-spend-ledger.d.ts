import { type SpendLedger } from "./spend-ledger.js";
export declare const LEDGER_BASENAME = "ledger-v1.json";
export declare const LOCK_BASENAME = "ledger.lock";
export declare const LOCK_RECLAIM_BASENAME = "ledger.lock.reclaim";
export declare const INITIALIZED_MARKER = "initialized";
export type FileSpendLedgerTesting = {
    lockWaitMs?: number;
    lockPollMs?: number;
    /** After reclaim confirms a dead pid, wait this long before deleting the lock (acceptance test 8). */
    pauseAfterReclaimConfirmMs?: number;
    /** Keeps the lock held inside one critical section (acceptance test 9). */
    holdLockMs?: number;
    /** When set, reclaim waits until this path exists before removing `ledger.lock` (acceptance test 8). */
    reclaimContinueFile?: string;
    /** When set, directory fsync after ledger rename throws this errno (tests only). */
    failDirFsyncWithCode?: string;
    /** When set, initialized-marker write after ledger rename throws this errno (tests only). */
    failInitMarkerWithCode?: string;
    /** Overwrites `ledger.lock` once when a dead-pid reclaim pauses (tests only). */
    replaceLockAfterReclaimConfirm?: string;
    /** Called when reclaim deletes are aborted because the lock changed (tests only). */
    onReclaimAborted?: () => void;
    /** When set, lock temp `writeFileSync` throws this errno (tests only). */
    failLockTmpWriteWithCode?: string;
    /** When true, lock temp `unlinkSync` after successful `link` throws EIO (tests only). */
    failLockTmpUnlink?: boolean;
    /** When set, the next `finishPayment` ledger rename throws this errno (tests only). */
    failFinishLedgerWriteWithCode?: string;
};
export type CreateFileSpendLedgerOptions = {
    dir: string;
    rulesPath?: string | null;
    rulesEnforced?: boolean;
    nowMs?: () => number;
    hostname?: string;
    testing?: FileSpendLedgerTesting;
};
type NodeFs = typeof import("node:fs");
/** True when the lock in this folder is one that no payment on this computer takes over. Reading only. */
export declare function foreignSpendLock(dir: string): Promise<boolean>;
export declare function createFileSpendLedger(options: CreateFileSpendLedgerOptions): SpendLedger;
/** Runs `task` while this process holds the lock file at `lockPath`. The lock of a process on this computer that ended is taken over. */
export declare function withFileLock<T>(dir: string, lockPath: string, task: (token: string) => Promise<T>, waitMs?: number): Promise<T>;
/** True while a lock on this computer is held by a process that is still running. */
export declare function lockHeldByLiveLocalProcess(fs: NodeFs, lockPath: string): boolean;
/** True when this process still owns the lock file. */
export declare function lockTokenMatches(fs: NodeFs, lockPath: string, token: string): boolean;
/** True when a lock file may be removed for age. Local locks are dropped only after takeover, not by mtime alone. */
export declare function recordLockAgeDropAllowed(fs: NodeFs, lockPath: string): boolean;
export {};
