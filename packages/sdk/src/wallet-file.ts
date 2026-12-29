/**
 * The wallet file on this computer: where it is and how it is read. Reading only, nothing here creates a file.
 * The same key file is read by every vet402 program that pays, so its format is one line: `0x` and 64 hex digits.
 * No path, key or file content ever goes into an error or a reason.
 */
import { basename, dirname, join } from "node:path";

export type WalletPaths = { dir: string; keyFile: string; wordsFile: string; infoFile: string; rulesFile: string; spendDir: string };

export type WalletInfoFile = {
  version: 1;
  address: `0x${string}`;
  createdAt: string;
  origin: "generated" | "restored_words" | "imported_key";
};

export type WalletFileRefusal = "wallet_file_missing" | "wallet_file_unsafe" | "wallet_file_invalid" | "wallet_address_mismatch";

export type WalletKeyFileResult =
  | { ok: true; privateKey: `0x${string}`; address: `0x${string}` }
  | { ok: false; reason: WalletFileRefusal };

/** Thrown where a result has no place for a refusal. `message` and `reason` are the refusal code. */
export class WalletFileError extends Error {
  readonly reason: WalletFileRefusal;
  constructor(reason: WalletFileRefusal) {
    super(reason);
    this.name = "WalletFileError";
    this.reason = reason;
  }
}

const KEY_LINE_RE = /^(0x[0-9a-fA-F]{64})(?:\r?\n)?$/;
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
/** A key line is 66 characters. Anything longer than this is another file. */
const MAX_KEY_FILE_BYTES = 256;
const MAX_INFO_FILE_BYTES = 64 * 1024;

export function walletPaths(home: string): WalletPaths {
  const root = join(home, ".vet402");
  const dir = join(root, "wallet");
  return {
    dir,
    keyFile: join(dir, "base.key"),
    wordsFile: join(dir, "words"),
    infoFile: join(dir, "wallet.json"),
    rulesFile: join(root, "spend-rules.json"),
    spendDir: join(root, "spend"),
  };
}

function errno(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

type FileFacts = { mode: number; uid: number; isFile(): boolean };

/** A regular file of this user that nobody else can open: mode 600 or 400. */
function keyFileIsPrivate(stat: FileFacts): boolean {
  if (!stat.isFile()) return false;
  const mode = stat.mode & 0o7777;
  if (mode !== 0o600 && mode !== 0o400) return false;
  const uid = process.getuid?.();
  return uid === undefined || stat.uid === uid;
}

async function readKeyText(path: string): Promise<{ ok: true; text: string } | { ok: false; reason: WalletFileRefusal }> {
  const { lstat, open } = await import("node:fs/promises");
  const { constants } = await import("node:fs");
  try {
    // Before the open, so that a pipe or a device is never opened.
    if (!keyFileIsPrivate(await lstat(path))) return { ok: false, reason: "wallet_file_unsafe" };
    const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
    try {
      // The file that was opened decides. The path can point to another one by now.
      const stat = await handle.stat();
      if (!keyFileIsPrivate(stat)) return { ok: false, reason: "wallet_file_unsafe" };
      if (stat.size > MAX_KEY_FILE_BYTES) return { ok: false, reason: "wallet_file_invalid" };
      return { ok: true, text: await handle.readFile("utf8") };
    } finally {
      await handle.close();
    }
  } catch (error) {
    const code = errno(error);
    return { ok: false, reason: code === "ENOENT" || code === "ENOTDIR" ? "wallet_file_missing" : "wallet_file_unsafe" };
  }
}

/** The address that `wallet.json` next to the key names. Null when there is no such statement to compare with. */
async function addressNamedBeside(keyPath: string): Promise<string | null> {
  const { lstat, readFile } = await import("node:fs/promises");
  const infoPath = join(dirname(keyPath), "wallet.json");
  if (basename(keyPath) === "wallet.json") return null;
  try {
    const stat = await lstat(infoPath);
    if (!stat.isFile() || stat.size > MAX_INFO_FILE_BYTES) return null;
    const info = JSON.parse(await readFile(infoPath, "utf8")) as Partial<WalletInfoFile> | null;
    if (info === null || typeof info !== "object" || info.version !== 1) return null;
    return typeof info.address === "string" && ADDRESS_RE.test(info.address) ? info.address : null;
  } catch {
    return null;
  }
}

/**
 * Reads the key file. Refuses a file that is missing, a link, not a regular file, owned by another user, or with a mode
 * other than 600 or 400 (`wallet_file_unsafe`), a file that does not hold exactly one key (`wallet_file_invalid`), and a
 * key that belongs to another address than the `wallet.json` next to it names (`wallet_address_mismatch`).
 *
 * Needs viem. Throws `viem_not_installed` when it cannot be loaded, because that says nothing about the file.
 */
export async function readWalletKeyFile(path: string): Promise<WalletKeyFileResult> {
  const read = await readKeyText(path);
  if (!read.ok) return read;
  const privateKey = KEY_LINE_RE.exec(read.text)?.[1] as `0x${string}` | undefined;
  if (privateKey === undefined) return { ok: false, reason: "wallet_file_invalid" };

  let accounts: typeof import("viem/accounts");
  try {
    accounts = await import("viem/accounts");
  } catch {
    throw new Error("viem_not_installed");
  }
  let address: `0x${string}`;
  try {
    address = accounts.privateKeyToAccount(privateKey).address;
  } catch {
    // 64 hex digits that are not a key of the curve, such as zero.
    return { ok: false, reason: "wallet_file_invalid" };
  }
  const named = await addressNamedBeside(path);
  if (named !== null && named.toLowerCase() !== address.toLowerCase()) return { ok: false, reason: "wallet_address_mismatch" };
  return { ok: true, privateKey, address };
}
