// ============================================================
// MppSolanaRequest、SOLANA_USDC_DECIMALS、canonicalJson、verifyMppChallengeId、buildMppSolanaChallenge を export する。
// 入口: MppSolanaRequest、SOLANA_USDC_DECIMALS、canonicalJson、verifyMppChallengeId、buildMppSolanaChallenge。
// ============================================================
import { createHmac, timingSafeEqual } from "node:crypto";
import { SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";
import {
  PAID_CHECK_CHALLENGE_TTL_MS,
  PAID_CHECK_REALM,
  paidCheckMppFeeSponsorEnabled,
  paidCheckSolanaFeePayerPublicKey,
  type PaidCheckRails,
} from "./config";

export type MppSolanaRequest = {
  amount: string;
  currency: string;
  recipient: string;
  methodDetails: {
    network: "mainnet";
    decimals: number;
    supportedModes: string[];
    feePayer?: boolean;
    feePayerKey?: string;
  };
};

/**
 * draft-solana-charge §7.2: an SPL charge must state the mint's decimals. Clients built on
 * solana-foundation/pay-kit (the pay CLI) refuse a challenge without it
 * ("methodDetails.decimals is required for SPL charges"). USDC on Solana has 6 decimals.
 * network is optional in the spec (default mainnet) and is stated so a client can pin it.
 */
export const SOLANA_USDC_DECIMALS = 6;

/**
 * JSON with object keys sorted at every level (RFC 8785 style for the values used here:
 * strings, integers, booleans, arrays, objects). The MPP request is sent as base64url of
 * canonical JSON. mppx re-serializes the request it echoes back with Json.canonicalize, so
 * a request issued in insertion order comes back as different bytes and the challenge id
 * (an HMAC over those bytes) no longer matches.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec).filter((k) => rec[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function b64urlJson(value: unknown): string {
  return Buffer.from(canonicalJson(value)).toString("base64url");
}

function hmacId(secret: string, parts: readonly string[]): string {
  const material = parts.join("|");
  return createHmac("sha256", secret).update(material).digest("base64url");
}

export function verifyMppChallengeId(secret: string, id: string, realm: string, method: string, intent: string, requestB64: string, expires: string): boolean {
  const expected = hmacId(secret, [realm, method, intent, requestB64, expires]);
  if (expected.length !== id.length) return false;
  try {
    return timingSafeEqual(Buffer.from(expected), Buffer.from(id));
  } catch {
    return false;
  }
}

export async function buildMppSolanaChallenge(
  rails: NonNullable<PaidCheckRails["solana"]>,
  amount: string,
  nowMs: number = Date.now(),
  supportedModes: readonly ("push" | "pull")[] = ["push"],
): Promise<{
  wwwAuthenticate: string;
  request: MppSolanaRequest;
  requestB64: string;
  expires: string;
  id: string;
}> {
  const methodDetails: MppSolanaRequest["methodDetails"] = {
    network: "mainnet",
    decimals: SOLANA_USDC_DECIMALS,
    supportedModes: [...supportedModes],
  };
  const feePayerKey = paidCheckMppFeeSponsorEnabled() ? await paidCheckSolanaFeePayerPublicKey() : null;
  if (feePayerKey) {
    methodDetails.feePayer = true;
    methodDetails.feePayerKey = feePayerKey;
  }
  const request: MppSolanaRequest = {
    amount,
    currency: SOLANA_USDC_MINT,
    recipient: rails.recipient,
    methodDetails,
  };
  const requestB64 = b64urlJson(request);
  const expires = new Date(nowMs + PAID_CHECK_CHALLENGE_TTL_MS).toISOString();
  const method = "solana";
  const intent = "charge";
  const id = hmacId(rails.secretKey, [PAID_CHECK_REALM, method, intent, requestB64, expires]);
  const wwwAuthenticate =
    `Payment id="${id}", realm="${PAID_CHECK_REALM}", method="${method}", intent="${intent}", ` +
    `request="${requestB64}", expires="${expires}"`;
  return { wwwAuthenticate, request, requestB64, expires, id };
}