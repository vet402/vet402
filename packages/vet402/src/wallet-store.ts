// The wallet folder ~/.vet402/wallet: base.key, words and wallet.json. It appears whole, by one rename, or not at all,
// and nothing here replaces or deletes a wallet that exists. No message or return value holds the key or the words.
import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { isAbsolute, join } from "node:path";
import { addressOfKey, newSecret, parseSecret, type Secret } from "./wallet-words.js";

type Address = `0x${string}`;
type Origin = "generated" | "restored_words" | "imported_key";
/** The same shape as WalletInfoFile of @vet402/sdk/wallet. */
type WalletInfo = { version: 1; address: Address; createdAt: string; origin: Origin };

/** unsafe: permissions, a link or another owner of a file in the wallet folder. damaged: its content. place: the folder itself. */
export type WalletRefusal = "unsafe" | "damaged" | "place" | "cannot_write" | "write_failed" | "windows";
export type FoundWallet = { state: "none" } | { state: "ready"; info: WalletInfo } | { state: "refused"; message: string; reason: WalletRefusal };
export type CreateWalletResult = { status: "created" | "kept"; address: Address } | { status: "refused"; message: string; reason: WalletRefusal };

export const WINDOWS = "Native Windows is not supported yet. Use WSL. Nothing was written.";
const DAMAGED = "The wallet in ~/.vet402/wallet could not be read. It was not changed.";
const UNSAFE = "The files in ~/.vet402/wallet must be regular files of your user with permission 600. They were not changed.";

const errno = (e: unknown): string => {
  const code = (e as NodeJS.ErrnoException)?.code;
  return typeof code === "string" && /^E[A-Z0-9]+$/.test(code) ? code : "";
};
/** Only the code of a file error is shown. */
export const writeFailed = (e: unknown): string =>
  `The wallet could not be written${errno(e) ? ` (${errno(e)})` : ""}. No wallet was changed.`;

const root = (home: string) => join(home, ".vet402");
const walletDir = (home: string) => join(root(home), "wallet");
const mine = (uid: number) => uid === (process.getuid?.() ?? uid);

/** null when the path is a folder of this user and not a link. A missing folder is "missing". */
function folderProblem(path: string, shown: string): string | null {
  let st;
  try {
    st = lstatSync(path);
  } catch (e) {
    if (errno(e) === "ENOENT") return "missing";
    throw e;
  }
  if (st.isSymbolicLink()) return `${shown} is a link. Nothing was written.`;
  if (!st.isDirectory()) return `${shown} is not a folder. Nothing was written.`;
  if (!mine(st.uid)) return `${shown} belongs to another user. Nothing was written.`;
  return null;
}

/** The text of a file that only this user can read, or null. */
function readPrivate(path: string): string | null {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    const mode = st.mode & 0o7777;
    if (!st.isFile() || !mine(st.uid) || (mode !== 0o600 && mode !== 0o400) || st.size > 4096) return null;
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

function parseInfo(text: string): WalletInfo | null {
  try {
    const v = JSON.parse(text) as WalletInfo;
    const ok =
      v.version === 1 &&
      /^0x[0-9a-fA-F]{40}$/.test(v.address) &&
      typeof v.createdAt === "string" &&
      ["generated", "restored_words", "imported_key"].includes(v.origin);
    return ok ? v : null;
  } catch {
    return null; // JSON.parse quotes its input
  }
}

async function readFolder(dir: string): Promise<FoundWallet> {
  const refused = (message: string): FoundWallet => ({ state: "refused", message, reason: message === UNSAFE ? "unsafe" : "damaged" });
  try {
    if ((lstatSync(dir).mode & 0o022) !== 0) return refused(UNSAFE);
    const key = readPrivate(join(dir, "base.key"));
    const infoText = readPrivate(join(dir, "wallet.json"));
    if (key === null || infoText === null) return refused(UNSAFE);
    const info = parseInfo(infoText);
    const address = /^0x[0-9a-fA-F]{64}\n?$/.test(key) ? await addressOfKey(key.trim()) : null;
    if (!info || !address || info.address.toLowerCase() !== address.toLowerCase()) return refused(DAMAGED);
    return { state: "ready", info: { ...info, address } };
  } catch (e) {
    return refused(errno(e) === "ELOOP" ? UNSAFE : DAMAGED);
  }
}

/** The wallet of this home. A link in the place of ~/.vet402 or of the wallet folder is refused. */
export async function findWallet(home: string): Promise<FoundWallet> {
  if (!isAbsolute(home)) return { state: "refused", message: "The home folder is not known. Nothing was written.", reason: "place" };
  try {
    for (const [path, shown] of [[root(home), "~/.vet402"], [walletDir(home), "~/.vet402/wallet"]]) {
      const problem = folderProblem(path, shown);
      if (problem === "missing") return { state: "none" };
      if (problem) return { state: "refused", message: problem, reason: "place" };
    }
  } catch {
    return { state: "refused", message: DAMAGED, reason: "damaged" };
  }
  return readFolder(walletDir(home));
}

/** The recovery words, checked against the address of the wallet. null when they cannot be read or belong to another wallet. */
export async function readWords(home: string, address: Address): Promise<string[] | null> {
  try {
    const text = readPrivate(join(walletDir(home), "words"));
    const parsed = text === null ? null : await parseSecret(text);
    return parsed?.ok && parsed.secret.words && parsed.secret.address === address ? parsed.secret.words.split(" ") : null;
  } catch {
    return null;
  }
}

function syncFolder(path: string): void {
  try {
    const fd = openSync(path, constants.O_RDONLY);
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // Some file systems cannot sync a folder.
  }
}

function writePrivate(path: string, text: string): void {
  const fd = openSync(path, "wx", 0o600);
  try {
    fchmodSync(fd, 0o600); // the umask may have removed bits
    writeFileSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

const DRAFT = /^\.wallet-(\d+)-[0-9a-f]{12}$/;
const OLD = /^\.wallet-old-[0-9a-f]{12}$/;
const suffix = () => randomBytes(6).toString("hex");

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return errno(e) !== "ESRCH";
  }
}

/** Takes the draft out of reach by a rename first, so a writer can never install a draft that is half deleted. */
function discard(home: string, draft: string): void {
  const old = join(root(home), `.wallet-old-${suffix()}`);
  try {
    renameSync(draft, old);
    rmSync(old, { recursive: true, force: true });
  } catch {
    // Installed or discarded by someone else. The next run tries again.
  }
}

/** Removes the drafts of runs that were killed. Their addresses were never shown. */
export function clearDrafts(home: string): void {
  try {
    if (folderProblem(root(home), "") !== null) return;
    for (const name of readdirSync(root(home))) {
      const pid = DRAFT.exec(name)?.[1];
      if (OLD.test(name)) rmSync(join(root(home), name), { recursive: true, force: true });
      else if (pid !== undefined && !isRunning(Number(pid))) discard(home, join(root(home), name));
    }
  } catch {
    // Cleaning up is not a reason to stop.
  }
}

/** Writes a new wallet. "exists" means that a wallet was there first and was left as it is. */
export async function installWallet(home: string, secret: Secret, origin: Origin): Promise<"installed" | "exists"> {
  const base = root(home);
  try {
    mkdirSync(base, { mode: 0o700 });
    chmodSync(base, 0o700);
    syncFolder(home);
  } catch (e) {
    if (errno(e) !== "EEXIST") throw e;
  }
  const fd = openSync(base, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    if ((fstatSync(fd).mode & 0o7777) !== 0o700) fchmodSync(fd, 0o700);
  } finally {
    closeSync(fd);
  }
  const draft = join(base, `.wallet-${process.pid}-${suffix()}`);
  try {
    mkdirSync(draft, { mode: 0o700 });
    chmodSync(draft, 0o700);
    const info: WalletInfo = { version: 1, address: secret.address, createdAt: new Date().toISOString(), origin };
    writePrivate(join(draft, "base.key"), `${secret.privateKey}\n`);
    if (secret.words !== null) writePrivate(join(draft, "words"), `${secret.words}\n`);
    writePrivate(join(draft, "wallet.json"), `${JSON.stringify(info, null, 2)}\n`);
    syncFolder(draft);
    // Read back what is on the disk. This also stops on a file system that does not keep permissions.
    const written = await readFolder(draft);
    if (written.state !== "ready" || written.info.address !== secret.address) throw new Error("read_back_failed");
    // rename fails when the target is a link, a file or a folder with anything in it
    if (folderProblem(walletDir(home), "") !== "missing") return "exists";
    renameSync(draft, walletDir(home));
  } catch (e) {
    if (["ENOTEMPTY", "EEXIST", "ENOTDIR"].includes(errno(e))) return "exists";
    throw e;
  } finally {
    discard(home, draft); // nothing is there after the rename
  }
  syncFolder(base);
  return "installed";
}

/** Creates the wallet once. A wallet that exists is kept, and one that cannot be read is refused and left as it is. */
export async function createWallet(home: string): Promise<CreateWalletResult> {
  if (process.platform === "win32") return { status: "refused", message: WINDOWS, reason: "windows" };
  try {
    let found = await findWallet(home);
    if (found.state === "none") {
      clearDrafts(home);
      const secret = await newSecret();
      if ((await installWallet(home, secret, "generated")) === "installed") return { status: "created", address: secret.address };
      found = await findWallet(home);
    } else if (found.state === "ready") clearDrafts(home);
    if (found.state === "ready") return { status: "kept", address: found.info.address };
    return found.state === "refused" ? { status: "refused", message: found.message, reason: found.reason } : { status: "refused", message: DAMAGED, reason: "damaged" };
  } catch (e) {
    return { status: "refused", message: writeFailed(e), reason: ["EACCES", "EPERM", "EROFS"].includes(errno(e)) ? "cannot_write" : "write_failed" };
  }
}
