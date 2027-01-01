import { getAddress, parseSignature, type Hex } from "viem";
import { isValidAddress } from "@/lib/chain/client";
import { INVOICE_CHAINS } from "./chains";

const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const ZERO = "0x0000000000000000000000000000000000000000";
const SECONDS_ISO_Z = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const SIG_RE = /^0x[0-9a-fA-F]{130}$/;

export const PAYMENT_REQUEST_BODY_MAX_BYTES = 8 * 1024;
export const PAYMENT_REQUEST_ISSUED_WINDOW_MS = 10 * 60_000;
export const PAYMENT_REQUEST_EXPIRES_MIN_MS = 5 * 60_000;
export const PAYMENT_REQUEST_EXPIRES_MAX_MS = 90 * 24 * 60 * 60_000;
export const PAYMENT_REQUEST_OPEN_CAP = 200;

const BIDI = /[\u202a-\u202e\u2066-\u2069]/;

/** 秒までの UTC。2 月 30 日のように別の日へ読み替わる物は断る。 */
export function isSecondsUtc(s: string): boolean {
  const ms = Date.parse(s);
  return SECONDS_ISO_Z.test(s) && !Number.isNaN(ms) && new Date(ms).toISOString() === s.replace("Z", ".000Z");
}

export function validatePaymentRequestNote(note: string): boolean {
  // 片方だけのサロゲートは保存する時に別の字に変わり、署名した文と合わなくなる
  if (/\p{Cs}/u.test(note)) return false;
  let cps = 0;
  for (const ch of note) {
    cps++;
    if (cps > 2000) return false;
    const c = ch.codePointAt(0)!;
    if (c === 10 || c === 13) continue;
    if (c <= 0x1f || (c >= 0x7f && c <= 0x9f)) return false;
    if (BIDI.test(ch)) return false;
  }
  return true;
}

export function isForbiddenPayTo(network: string, payTo: string): boolean {
  const chain = INVOICE_CHAINS[network];
  if (!chain) return true;
  const lower = payTo.toLowerCase();
  return lower === ZERO || lower === chain.usdc.toLowerCase();
}

export function normalizePayTo(payTo: string): string | null {
  if (!isValidAddress(payTo)) return null;
  try {
    return getAddress(payTo).toLowerCase();
  } catch {
    return null;
  }
}

/** high-s と v ∉ {27,28} は受理しない（別の id が同じ本文から作れる）。 */
export function isStrictEcdsaSignature(signature: string): signature is Hex {
  if (!SIG_RE.test(signature)) return false;
  const v = parseInt(signature.slice(-2), 16);
  if (v !== 27 && v !== 28) return false;
  try {
    const { s } = parseSignature(signature as Hex);
    if (BigInt(s) > SECP256K1_N / 2n) return false;
    return true;
  } catch {
    return false;
  }
}
