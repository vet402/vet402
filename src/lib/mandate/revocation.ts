import type { MandateV1 } from "./types";
import { MANDATE_REVOCATION_CACHE_TTL_SECONDS } from "./config";

export type MandateRevocationList = {
  type: "vet402_mandate_revocations.v1";
  revoked_nonces: string[];
};

type CacheEntry = { expiresAt: number; list: MandateRevocationList | "unavailable" };

const cache = new Map<string, CacheEntry>();

export type MandateRevocationFetcher = (url: string) => Promise<MandateRevocationList | "unavailable" | unknown>;

export type MandateRevocationListVerifier = (list: unknown, locator: string) => Promise<boolean>;

let testFetcher: MandateRevocationFetcher | null = null;
let testVerifier: MandateRevocationListVerifier | null = null;
let testClock: (() => number) | null = null;

/** Tests inject a fetcher (no network). */
export function setMandateRevocationFetcherForTests(fetcher: MandateRevocationFetcher | null): void {
  testFetcher = fetcher;
}

/** Tests inject a list verifier. Production default cannot verify (SPEC_GAP). */
export function setMandateRevocationListVerifierForTests(verifier: MandateRevocationListVerifier | null): void {
  testVerifier = verifier;
}

export function setMandateRevocationClockForTests(clock: (() => number) | null): void {
  testClock = clock;
}

export function mandateRevocationCacheSizeForTests(): number {
  return cache.size;
}

function cacheNow(): number {
  return testClock ? testClock() : Date.now();
}

function pruneExpiredCache(now: number): void {
  for (const [locator, entry] of cache) {
    if (entry.expiresAt <= now) cache.delete(locator);
  }
}

/**
 * SPEC_GAP: spec_v2.2.md §4.4 line 833 names https_signed_list but does not
 * define the list schema, signing key, or algorithm. Fail closed.
 */
async function defaultListVerifier(_list: unknown, _locator: string): Promise<boolean> {
  return false;
}

function asRevocationList(list: unknown): MandateRevocationList | null {
  if (!list || typeof list !== "object") return null;
  const row = list as { type?: unknown; revoked_nonces?: unknown };
  if (row.type !== "vet402_mandate_revocations.v1") return null;
  if (!Array.isArray(row.revoked_nonces)) return null;
  if (!row.revoked_nonces.every((n) => typeof n === "string")) return null;
  return { type: "vet402_mandate_revocations.v1", revoked_nonces: row.revoked_nonces as string[] };
}

async function defaultFetcher(_url: string): Promise<MandateRevocationList | "unavailable"> {
  return "unavailable";
}

export async function checkMandateRevoked(
  mandate: MandateV1,
  fetcher: MandateRevocationFetcher = testFetcher ?? defaultFetcher,
): Promise<{ revoked: boolean | null; unavailable: boolean }> {
  const kind = mandate.revocation_source.kind;
  if (kind === "onchain_erc7710") {
    return { revoked: null, unavailable: true };
  }
  const locator = mandate.revocation_source.locator.trim();
  if (!locator.startsWith("https://")) {
    return { revoked: null, unavailable: true };
  }
  const now = cacheNow();
  pruneExpiredCache(now);
  let entry = cache.get(locator);
  if (!entry || entry.expiresAt <= now) {
    const fetched = await fetcher(locator);
    if (fetched === "unavailable") {
      entry = {
        list: "unavailable",
        expiresAt: now + MANDATE_REVOCATION_CACHE_TTL_SECONDS * 1000,
      };
    } else {
      const verifier = testVerifier ?? defaultListVerifier;
      const signed = await verifier(fetched, locator);
      const parsed = signed ? asRevocationList(fetched) : null;
      entry = {
        list: parsed ?? "unavailable",
        expiresAt: now + MANDATE_REVOCATION_CACHE_TTL_SECONDS * 1000,
      };
    }
    cache.set(locator, entry);
  }
  if (entry.list === "unavailable") {
    return { revoked: null, unavailable: true };
  }
  const revoked = entry.list.revoked_nonces.some(
    (n) => n.toLowerCase() === mandate.nonce.toLowerCase(),
  );
  return { revoked, unavailable: false };
}

/** Tests only. */
export function clearMandateRevocationCacheForTests(): void {
  cache.clear();
}