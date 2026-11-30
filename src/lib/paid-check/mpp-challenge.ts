import { createHmac, timingSafeEqual } from "node:crypto";
import { SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";
import { PAID_CHECK_CHALLENGE_TTL_MS, PAID_CHECK_REALM, type PaidCheckRails } from "./config";

export type MppSolanaRequest = {
  amount: string;
  currency: string;
  recipient: string;
  methodDetails: { network: "mainnet"; decimals: number; supportedModes: string[] };
};

/**
 * draft-solana-charge §7.2: an SPL charge must state the mint's decimals. Clients built on
 * solana-foundation/pay-kit (the pay CLI) refuse a challenge without it
 * ("methodDetails.decimals is required for SPL charges"). USDC on Solana has 6 decimals.
 * network is optional in the spec (default mainnet) and is stated so a client can pin it.
 */
export const SOLANA_USDC_DECIMALS = 6;

function b64urlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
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

export function buildMppSolanaChallenge(
  rails: NonNullable<PaidCheckRails["solana"]>,
  amount: string,
  nowMs: number = Date.now(),
  supportedModes: readonly ("push" | "pull")[] = ["push"],
): {
  wwwAuthenticate: string;
  request: MppSolanaRequest;
  requestB64: string;
  expires: string;
  id: string;
} {
  const request: MppSolanaRequest = {
    amount,
    currency: SOLANA_USDC_MINT,
    recipient: rails.recipient,
    methodDetails: { network: "mainnet", decimals: SOLANA_USDC_DECIMALS, supportedModes: [...supportedModes] },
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