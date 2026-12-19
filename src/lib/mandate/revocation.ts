import type { MandateV1 } from "./types";
import { MANDATE_REVOCATION_CACHE_TTL_SECONDS } from "./config";

export type MandateRevocationList = {
  type: "vet402_mandate_revocations.v1";
  revoked_nonces: string[];
};

type CacheEntry = { expiresAt: number; list: MandateRevocationList | "unavailable" };

const cache = new Map<string, CacheEntry>();

export type MandateRevocationFetcher = (url: string) => Promise<MandateRevocationList | "unavailable">;

let testFetcher: MandateRevocationFetcher | null = null;

/** Tests inject a fetcher (no network). */
export function setMandateRevocationFetcherForTests(fetcher: MandateRevocationFetcher | null): void {
  testFetcher = fetcher;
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
  const now = Date.now();
  let entry = cache.get(locator);
  if (!entry || entry.expiresAt <= now) {
    const list = await fetcher(locator);
    entry = {
      list,
      expiresAt: now + MANDATE_REVOCATION_CACHE_TTL_SECONDS * 1000,
    };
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