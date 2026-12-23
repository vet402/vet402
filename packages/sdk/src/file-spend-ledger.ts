/**
 * File-backed spend ledger with hostname-scoped lock reclaim.
 */
import { hostname } from "node:os";
import {
  emptySpendLedgerFile,
  finishPaymentOnLedger,
  parseSpendLedgerFile,
  reservePaymentOnLedger,
  type FinishPaymentInput,
  type SpendLedger,
  type SpendLedgerFile,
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

type ReadLockPayload = LockPayload | null | "absent";

function readLockPayload(fs: NodeFs, path: string): ReadLockPayload {
  try {
    if (!fs.existsSync(path)) return "absent";
    const row = JSON.parse(fs.readFileSync(path, "utf8")) as LockPayload;
    if (typeof row.pid !== "number" || typeof row.hostname !== "string" || typeof row.token !== "string") return null;
    return row;
  } catch {
    if (!fs.existsSync(path)) return "absent";
    return null;
  }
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
    try {
      const text = await fs.readFile(ledgerPath, "utf8");
      const parsed = parseSpendLedgerFile(JSON.parse(text));
      if (parsed === null) throw new SpendLedgerRefusal("spend_ledger_unreadable");
      return parsed;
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

  async function writeLedger(ledger: SpendLedgerFile): Promise<void> {
    const { open, rename, chmod, mkdir, writeFile } = await import("node:fs/promises");
    const fsSync = await import("node:fs");
    await mkdir(dir, { recursive: true, mode: 0o700 });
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
      // Ledger rename succeeded; ignore directory fsync errors so reserve can still return rowId.
    }
    try {
      if (testing.failInitMarkerWithCode !== undefined) {
        throw Object.assign(new Error("simulated_init_marker"), { code: testing.failInitMarkerWithCode });
      }
      await writeFile(initializedPath, `${clock()}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
    } catch (error) {
      if (errnoCode(error) === "EEXIST") return;
      // Ledger rename succeeded; ignore marker write errors so reserve can still return rowId.
    }
  }

  async function loadRulesInsideLock(ledger: SpendLedgerFile): Promise<{ rules: SpendRules | null; ledger: SpendLedgerFile }> {
    if (rulesPath === null) return { rules: null, ledger };
    const loaded = await loadSpendRulesFile(rulesPath);
    if (!loaded.ok) {
      if (ledger.rulesSeen && loaded.code === "spend_rules_missing") throw new SpendLedgerRefusal("spend_rules_missing");
      throw new SpendLedgerRefusal(loaded.code);
    }
    return {
      rules: loaded.rules,
      ledger: ledger.rulesSeen ? ledger : { ...ledger, rulesSeen: true },
    };
  }

  return {
    reservePayment: async (input) => {
      try {
        return await withLedgerLock(async () => {
          const ledger0 = await readLedgerOrThrow();
          const { rules, ledger: ledger1 } = await loadRulesInsideLock(ledger0);
          const result = reservePaymentOnLedger(ledger1, { ...input, rules, rulesEnforced });
          if (!result.ok) return result;
          try {
            await writeLedger(result.ledger);
          } catch (error) {
            if (error instanceof SpendLedgerRefusal) throw error;
            throw new SpendLedgerRefusal("spend_ledger_unwritable");
          }
          return { ok: true as const, rowId: result.row.id };
        });
      } catch (error) {
        if (error instanceof SpendLedgerRefusal) return { ok: false as const, refusal: error };
        return { ok: false as const, refusal: new SpendLedgerRefusal("spend_ledger_unwritable") };
      }
    },
    finishPayment: async (input: FinishPaymentInput) => {
      try {
        return await withLedgerLock(async () => {
          const ledger0 = await readLedgerOrThrow();
          const { ledger: ledger1 } = await loadRulesInsideLock(ledger0);
          const result = finishPaymentOnLedger(ledger1, input);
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
  };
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

  const tmp = `${dir}/.lock-part-${process.pid}-${Math.random().toString(16).slice(2)}`;
  const payload: LockPayload = { pid: process.pid, hostname, token };
  try {
    fs.writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 });
    fs.linkSync(tmp, lockPath);
    fs.unlinkSync(tmp);
    return "acquired";
  } catch (error) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // temp absent
    }
    if (errnoCode(error) !== "EEXIST") return new SpendLedgerRefusal("spend_ledger_busy");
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
    return new SpendLedgerRefusal("spend_ledger_busy");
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