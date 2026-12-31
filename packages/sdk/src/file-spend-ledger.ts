/**
 * File-backed spend ledger with hostname-scoped lock reclaim.
 */
import { hostname } from "node:os";
import { waitBeforeReadingPaymentStores } from "./answer-ack-clearing.js";
import {
  acknowledgeAnswerOnLedger,
  recordAnswerSavedPathOnLedger,
  emptySpendLedgerFile,
  finishPaymentIfUnchangedOnLedger,
  finishPaymentOnLedger,
  isMaxPerDaySpendRule,
  ledgerInfraShouldBlockWhenRulesOptional,
  finishedPaymentsOnLedger,
  heldPaymentsOnLedger,
  openPaymentsOnLedger,
  parseSpendLedgerFile,
  pickExpiredPendingForReconcile,
  beginApprovalHoldOnLedger,
  finalizeApprovalHoldOnLedger,
  reservePaymentOnLedger,
  spendRulesAreActive,
  type FinishPaymentIfUnchangedInput,
  type FinishPaymentInput,
  type ReservePaymentOptions,
  type SpendLedger,
  type SpendLedgerFile,
  type SpendLedgerRow,
  SpendLedgerRefusal,
} from "./spend-ledger.js";
import { loadSpendRulesFile } from "./spend-rules-file.js";
import type { SpendRules } from "./spend-rules.js";

export const LEDGER_BASENAME = "ledger-v1.json";
export const LOCK_BASENAME = "ledger.lock";
export const LOCK_RECLAIM_BASENAME = "ledger.lock.reclaim";
export const INITIALIZED_MARKER = "initialized";

const DEFAULT_LOCK_WAIT_MS = 10_000;
const DEFAULT_LOCK_POLL_MS = 25;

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

type LockPayload = { pid: number; hostname: string; token: string };

type NodeFs = typeof import("node:fs");

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function errnoCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errnoCode(error) === "EPERM";
  }
}

function ledgerProcessUid(fallbackUid: number): number {
  return process.getuid?.() ?? fallbackUid;
}

function ledgerOwnerOk(fileUid: number, processUid: number): boolean {
  return fileUid === processUid || fileUid === 0;
}

function ledgerFilePermissionsOk(mode: number, uid: number, processUid: number): boolean {
  if ((mode & 0o022) !== 0) return false;
  return ledgerOwnerOk(uid, processUid);
}

function ensureSpendDirectory(fs: NodeFs, dir: string): SpendLedgerRefusal | null {
  try {
    const st = fs.lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      return new SpendLedgerRefusal("spend_ledger_unwritable");
    }
    const uid = ledgerProcessUid(st.uid);
    if (!ledgerOwnerOk(st.uid, uid)) {
      return new SpendLedgerRefusal("spend_ledger_unwritable");
    }
    if ((st.mode & 0o022) !== 0) {
      fs.chmodSync(dir, 0o700);
    }
    return null;
  } catch {
    return new SpendLedgerRefusal("spend_ledger_unwritable");
  }
}

function lockPathNotRegularFile(fs: NodeFs, path: string): boolean {
  try {
    return !fs.lstatSync(path).isFile();
  } catch (error) {
    // Another process can release the lock at any moment: gone is not damaged.
    return errnoCode(error) !== "ENOENT";
  }
}

type ReadLockPayload = LockPayload | null | "absent";

function readLockPayload(fs: NodeFs, path: string): ReadLockPayload {
  try {
    if (lockPathNotRegularFile(fs, path)) return null;
    const row = JSON.parse(fs.readFileSync(path, "utf8")) as LockPayload;
    if (typeof row.pid !== "number" || typeof row.hostname !== "string" || typeof row.token !== "string") return null;
    return row;
  } catch (error) {
    return errnoCode(error) === "ENOENT" ? "absent" : null;
  }
}

/** True when the lock in this folder is one that no payment on this computer takes over. Reading only. */
export async function foreignSpendLock(dir: string): Promise<boolean> {
  const row = readLockPayload(await import("node:fs"), `${dir}/${LOCK_BASENAME}`);
  return row !== "absent" && (row === null || row.hostname !== hostname());
}

export function createFileSpendLedger(options: CreateFileSpendLedgerOptions): SpendLedger {
  const dir = options.dir;
  if (typeof dir !== "string" || dir.trim() === "") throw new Error("invalid_spend_ledger_dir");
  const rulesPath = options.rulesPath ?? null;
  const rulesEnforced = options.rulesEnforced === true;
  const clock = options.nowMs ?? (() => Date.now());
  const resolvedHost = options.hostname ?? hostname();
  const testing = options.testing ?? {};
  const lockWaitMs = testing.lockWaitMs ?? DEFAULT_LOCK_WAIT_MS;
  const lockPollMs = testing.lockPollMs ?? DEFAULT_LOCK_POLL_MS;
  const lockPath = `${dir}/${LOCK_BASENAME}`;
  const ledgerPath = `${dir}/${LEDGER_BASENAME}`;
  const initializedPath = `${dir}/${INITIALIZED_MARKER}`;
  const reclaimPath = `${dir}/${LOCK_RECLAIM_BASENAME}`;
  let tail: Promise<unknown> = Promise.resolve();
  const reclaimSwap = { used: false };
  let failNextFinishWrite = false;

  async function rulesFilePresentOnDisk(): Promise<boolean> {
    if (rulesPath === null) return false;
    try {
      const { statSync } = await import("node:fs");
      statSync(rulesPath);
      return true;
    } catch (error) {
      // Absent only when the system says so. A folder that cannot be searched hides whether rules exist.
      const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
      return code !== "ENOENT" && code !== "ENOTDIR";
    }
  }

  /** False only when there is no ledger yet, or a whole one says no rules were ever applied. */
  async function ledgerMayHaveHadRules(): Promise<boolean> {
    const { lstatSync, readFileSync } = await import("node:fs");
    try {
      // A pipe or a link in its place is not read: it could wait forever or show another file.
      if (!lstatSync(ledgerPath).isFile()) return true;
      const file = parseSpendLedgerFile(JSON.parse(readFileSync(ledgerPath, "utf8")));
      return file === null || file.rulesSeen;
    } catch (error) {
      // ENOTDIR: a file stands where a folder of this path would be, so no ledger is there either.
      return !["ENOENT", "ENOTDIR"].includes(errnoCode(error) ?? "");
    }
  }

  async function tagInfraRefusal(refusal: SpendLedgerRefusal): Promise<SpendLedgerRefusal> {
    if (
      refusal.code !== "spend_ledger_unreadable" &&
      refusal.code !== "spend_ledger_unwritable" &&
      refusal.code !== "spend_ledger_busy"
    ) {
      return refusal;
    }
    if (refusal.rulesActive !== undefined) return refusal;
    const rulesFilePresent = await rulesFilePresentOnDisk();
    let rulesActive = spendRulesAreActive(rulesEnforced, rulesFilePresent);
    if (refusal.code === "spend_ledger_unreadable" && !rulesActive) {
      try {
        const { readFileSync } = await import("node:fs");
        const raw = readFileSync(ledgerPath, "utf8");
        rulesActive = ledgerInfraShouldBlockWhenRulesOptional(rulesEnforced, rulesFilePresent, raw);
      } catch {
        rulesActive = ledgerInfraShouldBlockWhenRulesOptional(rulesEnforced, rulesFilePresent, undefined);
      }
    } else if (!rulesActive) {
      // Busy or unwritable: the ledger itself was not looked at yet, and it may say that spend rules were in use here.
      rulesActive = await ledgerMayHaveHadRules();
    }
    return new SpendLedgerRefusal(refusal.code, {
      busyFiles: refusal.busyFiles,
      rulesActive,
    });
  }

  function withLedgerLock<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(() => runWithLock(), () => runWithLock());
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;

    async function runWithLock(): Promise<T> {
      const fs = await import("node:fs");
      const { mkdir } = await import("node:fs/promises");
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const dirRefusal = ensureSpendDirectory(fs, dir);
      if (dirRefusal !== null) throw dirRefusal;
      const started = clock();
      const token = `${process.pid}-${started}-${Math.random().toString(16).slice(2)}`;
      let acquired = false;
      try {
        while (clock() - started < lockWaitMs) {
          try {
            const { accessSync, constants } = await import("node:fs");
            accessSync(dir, constants.W_OK);
          } catch {
            throw new SpendLedgerRefusal("spend_ledger_unwritable");
          }
          const step = attemptAcquire(fs, lockPath, reclaimPath, dir, resolvedHost, token, testing, reclaimSwap);
          if (step === "acquired") {
            acquired = true;
            break;
          }
          if (step instanceof SpendLedgerRefusal) throw step;
          await sleep(Math.min(lockPollMs, lockWaitMs - (clock() - started)));
        }
        if (!acquired) {
          const busyFiles: string[] = [];
          if (fs.existsSync(reclaimPath)) busyFiles.push(reclaimPath);
          if (fs.existsSync(lockPath)) busyFiles.push(lockPath);
          throw new SpendLedgerRefusal("spend_ledger_busy", { busyFiles: busyFiles.length > 0 ? busyFiles : undefined });
        }
        if (testing.holdLockMs !== undefined && testing.holdLockMs > 0) await sleep(testing.holdLockMs);
        return await task();
      } finally {
        if (acquired) releaseLock(fs, lockPath, token);
      }
    }
  }

  async function readLedgerOrThrow(): Promise<SpendLedgerFile> {
    const fs = await import("node:fs/promises");
    const { constants } = await import("node:fs");
    try {
      let preStat;
      try {
        preStat = await fs.lstat(ledgerPath);
      } catch (lerr) {
        if ((lerr as { code?: string })?.code === "ENOENT") throw lerr;
        throw new SpendLedgerRefusal("spend_ledger_unreadable");
      }
      if (!preStat.isFile()) throw new SpendLedgerRefusal("spend_ledger_unreadable");
      const handle = await fs.open(ledgerPath, constants.O_RDONLY | constants.O_NONBLOCK);
      try {
        const stat = await handle.stat();
        if (!stat.isFile()) throw new SpendLedgerRefusal("spend_ledger_unreadable");
        const processUid = ledgerProcessUid(stat.uid);
        if (!ledgerFilePermissionsOk(stat.mode, stat.uid, processUid)) {
          throw new SpendLedgerRefusal("spend_ledger_unreadable");
        }
        const text = await handle.readFile("utf8");
        const parsed = parseSpendLedgerFile(JSON.parse(text));
        if (parsed === null) throw new SpendLedgerRefusal("spend_ledger_unreadable");
        return parsed;
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (error instanceof SpendLedgerRefusal) throw error;
      if ((error as { code?: string })?.code === "ENOENT") {
        try {
          await fs.access(initializedPath);
          throw new SpendLedgerRefusal("spend_ledger_unreadable");
        } catch (inner) {
          if (inner instanceof SpendLedgerRefusal) throw inner;
          if ((inner as { code?: string })?.code === "ENOENT") return emptySpendLedgerFile();
          throw new SpendLedgerRefusal("spend_ledger_unreadable");
        }
      }
      throw new SpendLedgerRefusal("spend_ledger_unreadable");
    }
  }

  async function writeLedger(ledger: SpendLedgerFile, opts?: { finishing?: boolean }): Promise<void> {
    const { open, rename, chmod, mkdir, writeFile } = await import("node:fs/promises");
    const fsSync = await import("node:fs");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if (opts?.finishing === true && failNextFinishWrite) {
      failNextFinishWrite = false;
      const code = testing.failFinishLedgerWriteWithCode ?? "ENOSPC";
      throw Object.assign(new Error("simulated_finish_ledger_write"), { code });
    }
    const part = `${ledgerPath}.${process.pid}.${Math.random().toString(16).slice(2)}`;
    const file = await open(part, "wx", 0o600);
    try {
      await file.writeFile(JSON.stringify(ledger));
      await file.sync();
    } finally {
      await file.close();
    }
    await chmod(part, 0o600);
    try {
      await rename(part, ledgerPath);
    } catch (error) {
      const { unlink } = await import("node:fs/promises");
      await unlink(part).catch(() => undefined);
      throw error;
    }
    try {
      if (testing.failDirFsyncWithCode !== undefined) {
        throw Object.assign(new Error("simulated_dir_fsync"), { code: testing.failDirFsyncWithCode });
      }
      const dfd = fsSync.openSync(dir, "r");
      try {
        fsSync.fsyncSync(dfd);
      } finally {
        fsSync.closeSync(dfd);
      }
    } catch {
      // Rename succeeded; returning unwritable would strand a reserved row and block later pays.
    }
    try {
      if (testing.failInitMarkerWithCode !== undefined) {
        throw Object.assign(new Error("simulated_init_marker"), { code: testing.failInitMarkerWithCode });
      }
      await writeFile(initializedPath, `${clock()}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
    } catch (error) {
      if (errnoCode(error) === "EEXIST") return;
      // Rename succeeded; returning unwritable would strand a reserved row and block later pays.
    }
  }

  async function loadRulesInsideLock(ledger: SpendLedgerFile): Promise<{ rules: SpendRules | null; ledger: SpendLedgerFile }> {
    if (rulesPath === null) return { rules: null, ledger };
    const loaded = await loadSpendRulesFile(rulesPath);
    if (!loaded.ok) {
      if (loaded.code === "spend_rules_missing") {
        if (ledger.rulesSeen || rulesEnforced) throw new SpendLedgerRefusal("spend_rules_missing");
        return { rules: null, ledger };
      }
      throw new SpendLedgerRefusal(loaded.code);
    }
    return {
      rules: loaded.rules,
      ledger: ledger.rulesSeen ? ledger : { ...ledger, rulesSeen: true },
    };
  }

  async function readLedgerUnlocked(): Promise<SpendLedgerFile> {
    return readLedgerOrThrow();
  }

  /** Null when the ledger cannot be read. */
  async function readRowsWithoutLock(): Promise<SpendLedgerRow[] | null> {
    await waitBeforeReadingPaymentStores();
    try {
      // No lock: the file is replaced in one step, so a read sees one whole version of it.
      return (await readLedgerOrThrow()).rows;
    } catch {
      const { lstat } = await import("node:fs/promises");
      // A file stands where a folder of this path would be, so there is no ledger.
      const code = await lstat(ledgerPath).then(() => undefined, errnoCode);
      return code === "ENOTDIR" ? [] : null;
    }
  }

  async function reconcileExpiredOutsideLock(nowMs: number, options: ReservePaymentOptions | undefined): Promise<boolean> {
    if (options?.reconcileExpiredPending === undefined) return false;
    const ledger0 = await readLedgerUnlocked();
    const expired = pickExpiredPendingForReconcile(ledger0.rows, nowMs, 5);
    if (expired.length === 0) return false;
    let changed = false;
    for (const row of expired) {
      const outcome = await options.reconcileExpiredPending(row);
      if (outcome === null) continue;
      const applied = await withLedgerLock(async () => {
        const ledger1 = await readLedgerOrThrow();
        const current = ledger1.rows.find((r) => r.id === row.id);
        if (current === undefined || current.state !== row.state || current.updatedAt !== row.updatedAt) return false;
        const result = finishPaymentIfUnchangedOnLedger(ledger1, {
          nowMs,
          rowId: row.id,
          expectedState: row.state,
          expectedUpdatedAt: row.updatedAt,
          outcome,
        });
        if (!result.ok) return false;
        try {
          await writeLedger(result.ledger);
        } catch {
          return false;
        }
        return true;
      });
      if (applied) changed = true;
    }
    return changed;
  }

  return {
    reservePayment: async (input, options?: ReservePaymentOptions) => {
      await waitBeforeReadingPaymentStores();
      const reserveOnce = async () =>
        withLedgerLock(async () => {
          const ledger0 = await readLedgerOrThrow();
          const { rules, ledger: ledger1 } = await loadRulesInsideLock(ledger0);
          const result = reservePaymentOnLedger(ledger1, { ...input, rules, rulesEnforced });
          if (!result.ok) return { ok: false as const, refusal: await tagInfraRefusal(result.refusal) };
          try {
            await writeLedger(result.ledger);
          } catch (error) {
            if (error instanceof SpendLedgerRefusal) throw error;
            throw new SpendLedgerRefusal("spend_ledger_unwritable");
          }
          return { ok: true as const, rowId: result.row.id };
        });

      try {
        let result = await reserveOnce();
        if (
          !result.ok &&
          result.refusal.code === "spend_rule_refused" &&
          isMaxPerDaySpendRule(result.refusal.spendRule) &&
          options?.reconcileExpiredPending !== undefined
        ) {
          const refreshed = await reconcileExpiredOutsideLock(input.nowMs, options);
          if (refreshed) result = await reserveOnce();
        }
        if (!result.ok) return { ...result, refusal: await tagInfraRefusal(result.refusal) };
        return result;
      } catch (error) {
        if (error instanceof SpendLedgerRefusal) return { ok: false as const, refusal: await tagInfraRefusal(error) };
        return {
          ok: false as const,
          refusal: await tagInfraRefusal(new SpendLedgerRefusal("spend_ledger_unwritable")),
        };
      }
    },
    finishPayment: async (input: FinishPaymentInput) => {
      try {
        if (testing.failFinishLedgerWriteWithCode !== undefined) failNextFinishWrite = true;
        return await withLedgerLock(async () => {
          const ledger0 = await readLedgerOrThrow();
          const { ledger: ledger1 } = await loadRulesInsideLock(ledger0);
          const result = finishPaymentOnLedger(ledger1, input);
          if (!result.ok) return result;
          try {
            await writeLedger(result.ledger, { finishing: true });
          } catch (error) {
            if (error instanceof SpendLedgerRefusal) throw error;
            throw new SpendLedgerRefusal("spend_ledger_unwritable");
          }
          return { ok: true as const };
        });
      } catch (error) {
        if (error instanceof SpendLedgerRefusal) return { ok: false as const, refusal: error };
        return { ok: false as const, refusal: new SpendLedgerRefusal("spend_ledger_unwritable") };
      }
    },
    finishPaymentIfUnchanged: async (input: FinishPaymentIfUnchangedInput) => {
      try {
        return await withLedgerLock(async () => {
          const ledger0 = await readLedgerOrThrow();
          const { ledger: ledger1 } = await loadRulesInsideLock(ledger0);
          const result = finishPaymentIfUnchangedOnLedger(ledger1, input);
          if (!result.ok) return result;
          try {
            await writeLedger(result.ledger, { finishing: true });
          } catch (error) {
            if (error instanceof SpendLedgerRefusal) throw error;
            throw new SpendLedgerRefusal("spend_ledger_unwritable");
          }
          return { ok: true as const };
        });
      } catch (error) {
        if (error instanceof SpendLedgerRefusal) return { ok: false as const, refusal: error };
        return { ok: false as const, refusal: new SpendLedgerRefusal("spend_ledger_unwritable") };
      }
    },
    beginApprovalHold: async (input) => {
      try {
        return await withLedgerLock(async () => {
          const ledger0 = await readLedgerOrThrow();
          const result = beginApprovalHoldOnLedger(ledger0, input);
          if (!result.ok) return { ok: false as const, refusal: await tagInfraRefusal(result.refusal) };
          try {
            await writeLedger(result.ledger);
          } catch (error) {
            if (error instanceof SpendLedgerRefusal) throw error;
            throw new SpendLedgerRefusal("spend_ledger_unwritable");
          }
          return { ok: true as const, rowId: result.rowId };
        });
      } catch (error) {
        if (error instanceof SpendLedgerRefusal) {
          return { ok: false as const, refusal: await tagInfraRefusal(error) };
        }
        return {
          ok: false as const,
          refusal: await tagInfraRefusal(new SpendLedgerRefusal("spend_ledger_unwritable")),
        };
      }
    },
    finalizeApprovalHold: async (input) => {
      try {
        return await withLedgerLock(async () => {
          const ledger0 = await readLedgerOrThrow();
          const result = finalizeApprovalHoldOnLedger(ledger0, input);
          if (!result.ok) return result;
          try {
            await writeLedger(result.ledger);
          } catch (error) {
            if (error instanceof SpendLedgerRefusal) throw error;
            throw new SpendLedgerRefusal("spend_ledger_unwritable");
          }
          return { ok: true as const };
        });
      } catch (error) {
        if (error instanceof SpendLedgerRefusal) return { ok: false as const, refusal: error };
        return { ok: false as const, refusal: new SpendLedgerRefusal("spend_ledger_unwritable") };
      }
    },
    acknowledgeAnswer: async (input) => {
      try {
        return await withLedgerLock(async () => {
          const ledger0 = await readLedgerOrThrow();
          const { ledger: ledger1 } = await loadRulesInsideLock(ledger0);
          const result = acknowledgeAnswerOnLedger(ledger1, input.nonce, input.nowMs ?? Date.now());
          if (!result.ok) return false;
          try {
            await writeLedger(result.ledger, { finishing: true });
          } catch {
            return false;
          }
          return true;
        });
      } catch {
        return false;
      }
    },
    listOpenPayments: async () => {
      const rows = await readRowsWithoutLock();
      return rows === null ? { ok: false as const } : { ok: true as const, rows: openPaymentsOnLedger(rows, clock()) };
    },
    listFinishedPayments: async () => {
      const rows = await readRowsWithoutLock();
      if (rows === null) return { ok: false as const };
      const nowMs = clock();
      return { ok: true as const, ids: finishedPaymentsOnLedger(rows, nowMs), heldIds: heldPaymentsOnLedger(rows, nowMs) };
    },
    recordAnswerSavedPath: async (input) => {
      try {
        return await withLedgerLock(async () => {
          const ledger0 = await readLedgerOrThrow();
          const { ledger: ledger1 } = await loadRulesInsideLock(ledger0);
          const result = recordAnswerSavedPathOnLedger(ledger1, input.nonce, input.path, input.nowMs ?? Date.now());
          if (!result.ok) return false;
          try {
            await writeLedger(result.ledger, { finishing: true });
          } catch {
            return false;
          }
          return true;
        });
      } catch {
        return false;
      }
    },
  };
}

/** Runs `task` while this process holds the lock file at `lockPath`. The lock of a process on this computer that ended is taken over. */
export async function withFileLock<T>(dir: string, lockPath: string, task: (token: string) => Promise<T>, waitMs = DEFAULT_LOCK_WAIT_MS): Promise<T> {
  const fs = await import("node:fs");
  const started = performance.now();
  const token = `${process.pid}-${started}-${Math.random().toString(16).slice(2)}`;
  for (;;) {
    const step = attemptAcquire(fs, lockPath, `${lockPath}.reclaim`, dir, hostname(), token, {}, { used: false });
    if (step === "acquired") break;
    if (step !== "retry" || performance.now() - started >= waitMs) throw new Error(`file_lock_busy: ${lockPath}`);
    await sleep(DEFAULT_LOCK_POLL_MS);
  }
  try {
    return await task(token);
  } finally {
    releaseLock(fs, lockPath, token);
  }
}

type AcquireStep = "acquired" | "retry" | SpendLedgerRefusal;

function attemptAcquire(
  fs: NodeFs,
  lockPath: string,
  reclaimPath: string,
  dir: string,
  hostname: string,
  token: string,
  testing: FileSpendLedgerTesting,
  reclaimSwap: { used: boolean },
): AcquireStep {
  if (fs.existsSync(reclaimPath)) {
    return "retry";
  }
  if (lockPathNotRegularFile(fs, lockPath)) {
    return new SpendLedgerRefusal("spend_ledger_busy", { busyFiles: [lockPath] });
  }

  const tmp = `${dir}/.lock-part-${process.pid}-${Math.random().toString(16).slice(2)}`;
  const payload: LockPayload = { pid: process.pid, hostname, token };
  try {
    if (testing.failLockTmpWriteWithCode !== undefined) {
      throw Object.assign(new Error("simulated_lock_tmp_write"), { code: testing.failLockTmpWriteWithCode });
    }
    fs.writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 });
    fs.linkSync(tmp, lockPath);
    try {
      if (testing.failLockTmpUnlink === true) {
        throw Object.assign(new Error("simulated_lock_tmp_unlink"), { code: "EIO" });
      }
      fs.unlinkSync(tmp);
    } catch {
      // Lock is at lockPath even when the temp name cannot be unlinked.
    }
    return "acquired";
  } catch (error) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // temp absent
    }
    const code = errnoCode(error);
    if (code === "ENOSPC" || code === "EACCES") {
      return new SpendLedgerRefusal("spend_ledger_unwritable");
    }
    if (code !== "EEXIST") {
      return new SpendLedgerRefusal("spend_ledger_busy", { busyFiles: [lockPath] });
    }
  }

  const existing = readLockPayload(fs, lockPath);
  if (existing === "absent") return "retry";
  if (existing === null) {
    return new SpendLedgerRefusal("spend_ledger_busy", { busyFiles: [lockPath] });
  }
  if (existing.hostname !== hostname) {
    return new SpendLedgerRefusal("spend_ledger_busy", { busyFiles: [lockPath] });
  }
  if (pidAlive(existing.pid)) return "retry";

  const reclaimTmp = `${dir}/.reclaim-part-${process.pid}-${Math.random().toString(16).slice(2)}`;
  try {
    fs.writeFileSync(reclaimTmp, JSON.stringify({ token: existing.token }), { mode: 0o600 });
    fs.linkSync(reclaimTmp, reclaimPath);
    fs.unlinkSync(reclaimTmp);
  } catch (error) {
    try {
      fs.unlinkSync(reclaimTmp);
    } catch {
      // ignore
    }
    if (errnoCode(error) === "EEXIST") return "retry";
    const reclaimCode = errnoCode(error);
    if (reclaimCode === "ENOSPC" || reclaimCode === "EACCES") {
      return new SpendLedgerRefusal("spend_ledger_unwritable");
    }
    return new SpendLedgerRefusal("spend_ledger_busy", { busyFiles: [lockPath, reclaimPath] });
  }

  const again = readLockPayload(fs, lockPath);
  if (again === "absent" || again === null || again.token !== existing.token || pidAlive(again.pid)) {
    try {
      fs.unlinkSync(reclaimPath);
    } catch {
      // operator cleans up
    }
    return "retry";
  }

  const pause = testing.pauseAfterReclaimConfirmMs ?? 0;
  if (pause > 0) {
    if (testing.replaceLockAfterReclaimConfirm !== undefined && !reclaimSwap.used) {
      reclaimSwap.used = true;
      fs.writeFileSync(lockPath, testing.replaceLockAfterReclaimConfirm, { mode: 0o600 });
    }
    sleepSync(pause);
  }
  const gate = testing.reclaimContinueFile;
  if (gate !== undefined) {
    while (!fs.existsSync(gate)) sleepSync(10);
  }

  const beforeDelete = readLockPayload(fs, lockPath);
  if (
    beforeDelete === "absent" ||
    beforeDelete === null ||
    beforeDelete.token !== existing.token ||
    pidAlive(beforeDelete.pid)
  ) {
    try {
      fs.unlinkSync(reclaimPath);
    } catch {
      // operator cleans up
    }
    testing.onReclaimAborted?.();
    return "retry";
  }

  try {
    fs.unlinkSync(lockPath);
    fs.unlinkSync(reclaimPath);
  } catch {
    return new SpendLedgerRefusal("spend_ledger_busy", { busyFiles: [reclaimPath] });
  }
  return "retry";
}

function sleepSync(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // Busy wait keeps the lock held in-process for deterministic tests.
  }
}

function releaseLock(fs: NodeFs, lockPath: string, token: string): void {
  try {
    const row = readLockPayload(fs, lockPath);
    if (row !== "absent" && row !== null && row.token === token) fs.unlinkSync(lockPath);
  } catch {
    // Owner changed under us.
  }
}

/** True while a lock on this computer is held by a process that is still running. */
export function lockHeldByLiveLocalProcess(fs: NodeFs, lockPath: string): boolean {
  const row = readLockPayload(fs, lockPath);
  if (row === "absent" || row === null) return false;
  return row.hostname === hostname() && pidAlive(row.pid);
}

/** True when this process still owns the lock file. */
export function lockTokenMatches(fs: NodeFs, lockPath: string, token: string): boolean {
  const row = readLockPayload(fs, lockPath);
  return row !== "absent" && row !== null && row.token === token;
}

/** True when a lock file may be removed for age. Local locks are dropped only after takeover, not by mtime alone. */
export function recordLockAgeDropAllowed(fs: NodeFs, lockPath: string): boolean {
  if (lockHeldByLiveLocalProcess(fs, lockPath)) return false;
  const row = readLockPayload(fs, lockPath);
  if (row !== "absent" && row !== null && row.hostname === hostname()) return false;
  return true;
}
