// ============================================================
// PAID_CHECK_DEFAULT_PRICE_ATOMIC、PAID_CHECK_API_PATH、paidCheckApiBaseUrl、PAID_CHECK_ROUTE、PAID_CHECK_REALM、PAID_CHECK_CHALLENGE_TTL_MS、PaidCheckRails、paidCheckPriceAtomic、ほか 8 個 を export する。
// 入口: PAID_CHECK_DEFAULT_PRICE_ATOMIC、PAID_CHECK_API_PATH、paidCheckApiBaseUrl、PAID_CHECK_ROUTE、PAID_CHECK_REALM、PAID_CHECK_CHALLENGE_TTL_MS、PaidCheckRails、paidCheckPriceAtomic、paidCheckRails、paidCheckMppPullEnabled、resetPaidCheckFeePayerKeypairCache、paidCheckMppFeeSponsorEnabled、ほか 4 個。
// ============================================================
import { getAddress, isAddress } from "viem";
import { Keypair } from "@solana/web3.js";
import { SITE_URL } from "@/lib/site-url";

export const PAID_CHECK_DEFAULT_PRICE_ATOMIC = "2000";
export const PAID_CHECK_API_PATH = "/api/v1/paid/check";

export function paidCheckApiBaseUrl(site: string = SITE_URL): string {
  return `${site}${PAID_CHECK_API_PATH}`;
}
export const PAID_CHECK_ROUTE = "paid:check";
export const PAID_CHECK_REALM = "vet402.com";
export const PAID_CHECK_CHALLENGE_TTL_MS = 5 * 60_000;

export type PaidCheckRails = {
  solana: { recipient: string; secretKey: string } | null;
  base: { payTo: string } | null;
};

export function paidCheckPriceAtomic(): string {
  const raw = process.env.PAID_CHECK_PRICE_ATOMIC?.trim();
  if (!raw) return PAID_CHECK_DEFAULT_PRICE_ATOMIC;
  if (!/^[1-9]\d*$/.test(raw)) return PAID_CHECK_DEFAULT_PRICE_ATOMIC;
  return raw;
}

export function paidCheckRails(): PaidCheckRails {
  const amount = paidCheckPriceAtomic();
  void amount;

  let solana: PaidCheckRails["solana"] = null;
  const recipient = process.env.PAID_CHECK_SOLANA_RECIPIENT?.trim();
  const mppSecret = process.env.MPP_SECRET_KEY?.trim();
  // The Solana rail checks the payment with our own RPC. Without one it is not offered.
  const solanaRpc = process.env.SOLANA_RPC_URL?.trim();
  if (recipient && mppSecret && solanaRpc) {
    solana = { recipient, secretKey: mppSecret };
  }

  let base: PaidCheckRails["base"] = null;
  const payToRaw = process.env.PAID_CHECK_BASE_PAYTO?.trim();
  if (payToRaw && isAddress(payToRaw)) {
    base = { payTo: getAddress(payToRaw) };
  }

  return { solana, base };
}

/**
 * MPP pull mode (the payer signs, vet402 broadcasts). Off unless PAID_CHECK_MPP_PULL=1.
 * The pay CLI (solana-foundation/pay) only sends pull credentials, so without this
 * a pay user cannot buy the paid check on Solana.
 */
export function paidCheckMppPullEnabled(): boolean {
  return process.env.PAID_CHECK_MPP_PULL?.trim() === "1";
}

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base58Decode(s: string): Uint8Array | null {
  if (!s) return null;
  let zeros = 0;
  while (zeros < s.length && s[zeros] === "1") zeros++;
  let n = 0n;
  for (const ch of s) {
    const i = BASE58.indexOf(ch);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  const bytes: number[] = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  return new Uint8Array([...new Array(zeros).fill(0), ...bytes]);
}

function parseFeePayerSecretBytes(): Uint8Array | null {
  const raw = process.env.PAID_CHECK_SOLANA_FEE_PAYER_SECRET?.trim() ?? "";
  if (!raw) return null;
  try {
    if (raw.startsWith("[")) {
      const arr = JSON.parse(raw) as number[];
      if (!Array.isArray(arr) || arr.length !== 64) return null;
      return Uint8Array.from(arr);
    }
    const bytes = base58Decode(raw);
    if (!bytes) return null;
    if (bytes.length === 64 || bytes.length === 32) return bytes;
    return null;
  } catch {
    return null;
  }
}

async function loadPaidCheckFeePayerKeypair(): Promise<Keypair | null> {
  const bytes = parseFeePayerSecretBytes();
  if (!bytes) return null;
  if (bytes.length === 64) return Keypair.fromSecretKey(bytes);
  if (bytes.length === 32) return Keypair.fromSeed(bytes);
  return null;
}

let feePayerKeypairCache: Keypair | null | undefined;
let feePayerKeypairLoad: Promise<Keypair | null> | undefined;

async function feePayerKeypair(): Promise<Keypair | null> {
  if (feePayerKeypairCache !== undefined) return feePayerKeypairCache;
  if (!feePayerKeypairLoad) feePayerKeypairLoad = loadPaidCheckFeePayerKeypair();
  feePayerKeypairCache = await feePayerKeypairLoad;
  return feePayerKeypairCache;
}

/** Clears the in-process fee-payer key cache (tests only). */
export function resetPaidCheckFeePayerKeypairCache(): void {
  feePayerKeypairCache = undefined;
  feePayerKeypairLoad = undefined;
}

/**
 * Solana fee sponsorship for MPP pull (pay CLI expects methodDetails.feePayer).
 * Requires PAID_CHECK_MPP_FEE_SPONSOR=1, MPP pull on, and a readable fee-payer secret.
 */
export function paidCheckMppFeeSponsorEnabled(): boolean {
  if (process.env.PAID_CHECK_MPP_FEE_SPONSOR?.trim() !== "1") return false;
  if (!paidCheckMppPullEnabled()) return false;
  return parseFeePayerSecretBytes() !== null;
}

/** Public key (base58) of the fee sponsor, or null when sponsorship is off. */
export async function paidCheckSolanaFeePayerPublicKey(): Promise<string | null> {
  if (!paidCheckMppFeeSponsorEnabled()) return null;
  const kp = await feePayerKeypair();
  return kp?.publicKey.toBase58() ?? null;
}

/** Keypair for co-signing sponsored pull txs. Never log or expose the return value. */
export async function paidCheckSolanaFeePayerKeypair(): Promise<Keypair | null> {
  if (!paidCheckMppFeeSponsorEnabled()) return null;
  return feePayerKeypair();
}

export function paidCheckFeeSponsorMaxPriorityLamports(): number {
  const raw = process.env.PAID_CHECK_FEE_SPONSOR_MAX_PRIORITY_LAMPORTS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return 10_000;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 10_000;
}

export function paidCheckConfigured(rails: PaidCheckRails = paidCheckRails()): boolean {
  return rails.solana !== null || rails.base !== null;
}