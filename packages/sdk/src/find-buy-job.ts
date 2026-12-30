/** Job identity for find-and-buy (payer, normalized source, GET, base). */
import { spendJobKeySha256 } from "./pay-or-refuse.js";

export type FindBuySource = { q: string; url?: undefined } | { url: string; q?: undefined };

export function normalizeFindBuySource(source: FindBuySource): { kind: "q" | "url"; value: string } {
  if ("q" in source && source.q !== undefined) {
    const q = source.q.trim();
    if (q.length < 3 || q.length > 80) throw new Error("invalid_query: q must be 3 to 80 characters");
    return { kind: "q", value: q };
  }
  const raw = source.url;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("invalid_url: pass an absolute https URL");
  }
  if (parsed.protocol !== "https:") throw new Error("invalid_url: the URL must use https");
  if (parsed.username !== "" || parsed.password !== "") throw new Error("invalid_url: userinfo is not allowed");
  parsed.hash = "";
  return { kind: "url", value: parsed.toString() };
}

/**
 * The last word is part of the name of the job, not the chain of the payment. It stays "base" on every chain: the same
 * job is one purchase wherever it is paid, and a name per chain would make two of it. Rows on disk carry this key too.
 */
export function findBuyJobMaterial(payer: string, source: FindBuySource): string {
  const norm = normalizeFindBuySource(source);
  return `${payer.toLowerCase()}\n${norm.kind}\n${norm.value}\nGET\nbase`;
}

export async function findBuyJobKeySha256(payer: string, source: FindBuySource): Promise<string> {
  return spendJobKeySha256(findBuyJobMaterial(payer, source));
}

export function jobFingerprintFromKey(jobKeyHex: string): string {
  return jobKeyHex.slice(0, 16);
}