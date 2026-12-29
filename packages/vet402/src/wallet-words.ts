// Keys and recovery words. Every key comes from viem. Errors from viem and its parts can quote their input, so
// nothing they throw leaves this file.
import { createHash } from "node:crypto";

export type Secret = { privateKey: `0x${string}`; address: `0x${string}`; words: string | null };
export type ParsedSecret = { ok: true; secret: Secret } | { ok: false; message: string };

const WRONG_SHAPE = "Expected 12 or 24 recovery words, or a key that starts with 0x and has 64 digits.";
const WRONG_WORDS = "These recovery words are not valid. Check the spelling and the order.";
const WRONG_KEY = "This key is not valid.";

/** The path is m/44'/60'/0'/0/0, the default of viem. */
async function fromWords(words: string): Promise<Secret> {
  const { mnemonicToAccount, privateKeyToAccount } = await import("viem/accounts");
  const account = mnemonicToAccount(words);
  const raw = account.getHdKey().privateKey;
  if (!raw) throw new Error("no_key");
  const privateKey: `0x${string}` = `0x${Buffer.from(raw).toString("hex")}`;
  if (privateKeyToAccount(privateKey).address !== account.address) throw new Error("address_mismatch");
  return { privateKey, address: account.address, words };
}

/** viem derives an account from any 12 words, so a typing mistake would open another, empty wallet. This check stops it. */
function wordsAreValid(words: string[], list: string[]): boolean {
  const indexes = words.map((w) => list.indexOf(w));
  if (indexes.includes(-1)) return false;
  const bits = indexes.map((i) => i.toString(2).padStart(11, "0")).join("");
  const size = (bits.length * 32) / 33;
  const entropy = Buffer.from(bits.slice(0, size).match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const sum = [...createHash("sha256").update(entropy).digest()].map((b) => b.toString(2).padStart(8, "0")).join("");
  return bits.slice(size) === sum.slice(0, bits.length - size);
}

export async function newSecret(): Promise<Secret> {
  try {
    const { english, generateMnemonic } = await import("viem/accounts");
    return await fromWords(generateMnemonic(english));
  } catch {
    throw new Error("key_creation_failed");
  }
}

/** The address of a key, or null when it is not a key. */
export async function addressOfKey(privateKey: string): Promise<`0x${string}` | null> {
  try {
    const { privateKeyToAccount } = await import("viem/accounts");
    return privateKeyToAccount(privateKey as `0x${string}`).address;
  } catch {
    return null;
  }
}

export async function parseSecret(text: string): Promise<ParsedSecret> {
  const parts = text.trim().toLowerCase().split(/\s+/);
  try {
    if (parts.length === 1 && /^0x[0-9a-f]{64}$/.test(parts[0])) {
      const privateKey = parts[0] as `0x${string}`;
      const address = await addressOfKey(privateKey);
      return address ? { ok: true, secret: { privateKey, address, words: null } } : { ok: false, message: WRONG_KEY };
    }
    if (parts.length !== 12 && parts.length !== 24) return { ok: false, message: WRONG_SHAPE };
    const { english } = await import("viem/accounts");
    if (!wordsAreValid(parts, english)) return { ok: false, message: WRONG_WORDS };
    return { ok: true, secret: await fromWords(parts.join(" ")) };
  } catch {
    return { ok: false, message: WRONG_WORDS };
  }
}
