/**
 * A payment journal on disk: one JSON file per request, readable by the owner only.
 *
 * It holds the authorization's public facts (nonce, payer, payee, amount, validity) and never a signature or a key.
 * A record of a purchase that was answered is removed, unless the caller named the job, because only unresolved
 * payments have to hold the next call.
 */
import { DELIVERED_KEY_PREFIX, HOLD_UNNAMED_MS, recordIsWellFormed, REQUEST_KEY_PREFIX, type SafePayJournal, type SafePayJournalRecord } from "./safe-pay-journal.js";

async function fileOf(dir: string, key: string): Promise<string> {
  const { join } = await import("node:path");
  const { createHash } = await import("node:crypto");
  // A mark has a name of its own, so it is found by age without being read, and `list()` never opens it.
  return join(dir, `${key.startsWith(DELIVERED_KEY_PREFIX) ? "done-" : ""}${createHash("sha256").update(key).digest("hex")}.json`);
}

const MARK_FILE_RE = /^done-[0-9a-f]{64}\.json$/;
/** Left behind by a process that ended in the middle of a write or of the clean-up. Nothing writes to such a name again. */
const MARK_LEFTOVER_RE = /^done-[0-9a-f]{64}\.json\.[0-9a-z.]+$/;

async function isOld(path: string): Promise<boolean> {
  const { stat } = await import("node:fs/promises");
  return Date.now() - (await stat(path)).mtimeMs > HOLD_UNNAMED_MS;
}

/** Removes a file that nobody has written for a day. */
async function dropIfOld(path: string): Promise<void> {
  const { link, rename, rm } = await import("node:fs/promises");
  if (!(await isOld(path))) return;
  // Another process may write this file right now. So it is moved first and its age is read again there.
  const aside = `${path}.${process.pid}.${Math.random().toString(16).slice(2)}`;
  await rename(path, aside);
  // A new one goes back, unless an even newer one has taken its place.
  if (!(await isOld(aside))) {
    try {
      await link(aside, path);
    } catch (error) {
      // Some file systems have no links.
      if ((error as { code?: string } | null)?.code !== "EEXIST") await rename(aside, path);
    }
  }
  await rm(aside, { force: true });
}

/**
 * Drops a lock file after a day only when it is not held here anymore. A live process on this computer keeps its lock
 * even when the file looks old. A dead process on this computer is left for takeover, not for mtime reclaim.
 */
async function dropIfOldRecordLock(lockPath: string): Promise<void> {
  const fs = await import("node:fs");
  const { recordLockAgeDropAllowed } = await import("./file-spend-ledger.js");
  try {
    if (!fs.existsSync(lockPath)) return;
  } catch {
    return;
  }
  if (!(await isOld(lockPath))) return;
  if (!recordLockAgeDropAllowed(fs, lockPath)) return;
  await dropIfOld(lockPath);
}

/** A mark is only compared by a call that was running at the delivery, so one that is older than a day goes. Never throws. */
async function dropOldMarks(dir: string): Promise<void> {
  const { readdir } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const names = await readdir(dir).catch((): string[] => []);
  for (const name of names) {
    const mark = MARK_FILE_RE.test(name);
    if (!mark && !MARK_LEFTOVER_RE.test(name)) continue;
    const path = join(dir, name);
    try {
      if (!(await isOld(path))) continue;
      // A call that writes this mark holds the same lock, so its mark is never out of its place.
      if (mark) await withRecordLock(dir, path, async () => dropIfOld(path), 0);
      else await dropIfOld(path);
    } catch {
      // Another process took it, or it stays until the next delivery.
    }
  }
}

/** Throws when something else than a directory is there. */
async function assertDirectory(dir: string): Promise<void> {
  const { stat } = await import("node:fs/promises");
  try {
    if (!(await stat(dir)).isDirectory()) {
      throw Object.assign(new Error(`ENOTDIR: not a directory, open '${dir}'`), { code: "ENOTDIR" });
    }
  } catch (error) {
    if ((error as { code?: string } | null)?.code !== "ENOENT") throw error;
  }
}

/** Creates the directory when it is missing. */
async function makeDir(dir: string): Promise<void> {
  const { mkdir } = await import("node:fs/promises");
  await assertDirectory(dir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
}

/** Writes the record in one step: a reader sees the old one or the new one. */
async function writeRecord(path: string, record: SafePayJournalRecord): Promise<void> {
  const { chmod, open, rename } = await import("node:fs/promises");
  const part = `${path}.${process.pid}.${Math.random().toString(16).slice(2)}`;
  const file = await open(part, "wx", 0o600);
  try {
    await file.writeFile(`${JSON.stringify(record)}\n`);
    await file.sync();
  } finally {
    await file.close();
  }
  await chmod(part, 0o600);
  await rename(part, path);
}

/**
 * Writes under a lock that is still this call's. `createLink` uses a link so an existing record is never overwritten.
 * False when the lock was lost before or after the write.
 */
async function writeRecordIfLockHeld(
  path: string,
  record: SafePayJournalRecord,
  lock: string,
  token: string,
  createLink: boolean,
): Promise<boolean> {
  const { chmod, link, open, rename, unlink } = await import("node:fs/promises");
  const fs = await import("node:fs");
  const { lockTokenMatches } = await import("./file-spend-ledger.js");
  if (!lockTokenMatches(fs, lock, token)) return false;
  const part = `${path}.${process.pid}.${Math.random().toString(16).slice(2)}`;
  const file = await open(part, "wx", 0o600);
  try {
    await file.writeFile(`${JSON.stringify(record)}\n`);
    await file.sync();
  } finally {
    await file.close();
  }
  await chmod(part, 0o600);
  if (recordLockPauseBeforePublish) await recordLockPauseBeforePublish(path);
  if (!lockTokenMatches(fs, lock, token)) {
    await unlink(part).catch(() => undefined);
    return false;
  }
  if (createLink) {
    try {
      await link(part, path);
      await unlink(part).catch(() => undefined);
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code === "EEXIST") {
        await unlink(part).catch(() => undefined);
        return false;
      }
      // Where hard links are missing, a rename is still atomic when nothing is there yet.
      if (code === "ENOTSUP" || code === "EPERM") {
        try {
          await rename(part, path);
        } catch (renameError) {
          await unlink(part).catch(() => undefined);
          if ((renameError as { code?: string } | null)?.code === "EEXIST") return false;
          throw renameError;
        }
      } else {
        await unlink(part).catch(() => undefined);
        throw error;
      }
    }
  } else {
    await rename(part, path);
  }
  if (recordLockPauseAfterPublish) await recordLockPauseAfterPublish(path);
  return lockTokenMatches(fs, lock, token);
}

/** No payment is behind it, or the payment is over and holds nothing. */
function isOver(key: string, record: SafePayJournalRecord): boolean {
  if (record.state === "unsigned") return true;
  return record.state === "paid" && record.delivered === true && record.answerPending !== true && key.startsWith(REQUEST_KEY_PREFIX);
}

/**
 * Reads, compares and writes one record while no other call of this package does. The lock is a file next to the record.
 * One that is left over from a process that ended is taken over, and one of another computer after a day.
 */
async function withRecordLock<T>(dir: string, path: string, task: (token: string) => Promise<T>, waitMs?: number): Promise<T> {
  const { withFileLock, lockHeldByLiveLocalProcess } = await import("./file-spend-ledger.js");
  const fs = await import("node:fs");
  const lock = `${path}.lock`;
  for (const file of [lock, `${lock}.reclaim`]) {
    if (file.endsWith(".reclaim") && lockHeldByLiveLocalProcess(fs, lock)) continue;
    await dropIfOldRecordLock(file).catch(() => undefined);
  }
  return withFileLock(dir, lock, task, waitMs);
}

/** Tests only. Runs inside a record lock after the record was read and before it is written. */
let recordLockPauseAfterGet: ((key: string) => Promise<void>) | undefined;
/** Tests only. Runs after the temp record was synced and before it is published under the request key. */
let recordLockPauseBeforePublish: ((path: string) => Promise<void>) | undefined;
let recordLockPauseAfterPublish: ((path: string) => Promise<void>) | undefined;

export function setRecordLockPauseAfterGetForTests(hook: ((key: string) => Promise<void>) | undefined): void {
  recordLockPauseAfterGet = hook;
}

export function setRecordLockPauseBeforePublishForTests(hook: ((path: string) => Promise<void>) | undefined): void {
  recordLockPauseBeforePublish = hook;
}

export function setRecordLockPauseAfterPublishForTests(hook: ((path: string) => Promise<void>) | undefined): void {
  recordLockPauseAfterPublish = hook;
}

/**
 * Keeps payment records in `dir`, which is created when missing. Processes that share the directory see each other's
 * payments, and of two that start the same request without an `idempotencyKey` at the same moment one signs. A call with
 * an `idempotencyKey` writes with `put`, so two such calls at the same moment can both sign.
 */
export function createFilePaymentJournal(dir: string): SafePayJournal {
  if (typeof dir !== "string" || dir.trim() === "") throw new Error("invalid_payment_journal: pass a directory path");
  const get = async (key: string): Promise<SafePayJournalRecord | null> => {
    const { readFile } = await import("node:fs/promises");
    const path = await fileOf(dir, key);
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") return null;
      throw error;
    }
    let record: unknown = null;
    let broken: unknown = null;
    try {
      record = JSON.parse(text);
    } catch (error) {
      broken = error;
    }
    if (broken === null && recordIsWellFormed(record)) return record;
    // A damaged file may stand for a live payment, so it stops the call. After the time a request is held for, it
    // cannot, and the next record is written over it. A job the caller named stays stopped until the caller looks.
    const unnamed = key.startsWith(REQUEST_KEY_PREFIX) || key.startsWith(DELIVERED_KEY_PREFIX);
    if (unnamed && (await isOld(path))) return null;
    if (broken !== null) throw broken;
    return record as SafePayJournalRecord;
  };
  return {
    durable: () => true,
    get,
    put: async (key, record) => {
      const { rm } = await import("node:fs/promises");
      const path = await fileOf(dir, key);
      if (isOver(key, record)) {
        await assertDirectory(dir);
        await rm(path, { force: true });
        return;
      }
      await makeDir(dir);
      if (!key.startsWith(DELIVERED_KEY_PREFIX)) return writeRecord(path, record);
      const lock = `${path}.lock`;
      await withRecordLock(dir, path, async (token) => {
        if (!(await writeRecordIfLockHeld(path, record, lock, token, false))) throw new Error("payment_journal_lock_lost");
      });
      await dropOldMarks(dir);
    },
    create: async (key, record, after) => {
      await makeDir(dir);
      const path = await fileOf(dir, key);
      const lock = `${path}.lock`;
      return withRecordLock(dir, path, async (token) => {
        const stored = await get(key);
        if (recordLockPauseAfterGet) await recordLockPauseAfterGet(key);
        if (stored !== null && stored.nonce !== after) return false;
        // A damaged file of more than a day reads as no record. It goes first, or the link below would find it there.
        if (stored === null) {
          await dropIfOld(path).catch((error) => {
            if ((error as { code?: string } | null)?.code !== "ENOENT") throw error;
          });
        }
        return writeRecordIfLockHeld(path, record, lock, token, stored === null);
      });
    },
    swap: async (key, record, nonce) => {
      const { rm } = await import("node:fs/promises");
      const fs = await import("node:fs");
      const { lockTokenMatches } = await import("./file-spend-ledger.js");
      await makeDir(dir);
      const path = await fileOf(dir, key);
      const lock = `${path}.lock`;
      return withRecordLock(dir, path, async (token) => {
        if ((await get(key))?.nonce !== nonce) return false;
        if (isOver(key, record)) {
          if (!lockTokenMatches(fs, lock, token)) return false;
          await rm(path, { force: true });
          return lockTokenMatches(fs, lock, token);
        }
        return writeRecordIfLockHeld(path, record, lock, token, false);
      });
    },
    list: async () => {
      const { readdir, readFile, stat } = await import("node:fs/promises");
      const { join } = await import("node:path");
      let names: string[];
      try {
        names = await readdir(dir);
      } catch (error) {
        const code = (error as { code?: string } | null)?.code;
        if (code === "ENOENT" || code === "ENOTDIR") return [];
        throw error;
      }
      const records: SafePayJournalRecord[] = [];
      for (const name of names) {
        if (!/^[0-9a-f]{64}\.json$/.test(name)) continue;
        const path = join(dir, name);
        try {
          const record: unknown = JSON.parse(await readFile(path, "utf8"));
          if (!recordIsWellFormed(record)) throw new Error("payment_journal_damaged");
          records.push(record);
        } catch (error) {
          if ((error as { code?: string } | null)?.code === "ENOENT") continue;
          // Which request a damaged file stands for is not known. After a day it can hold no live payment.
          if (Date.now() - (await stat(path)).mtimeMs <= HOLD_UNNAMED_MS) throw error;
        }
      }
      return records;
    },
  };
}
