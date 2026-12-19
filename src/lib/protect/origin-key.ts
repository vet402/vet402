import { normalizeResourceKey } from "@/lib/observatory/catalog-source";

/** Matches protect_outcomes.origin (vet402 resource_key: host+path, lower case host). */
export function protectResourceKeyFromCanonicalUrl(canonicalUrl: string): string | null {
  const trimmed = canonicalUrl.trim();
  if (!trimmed) return null;
  try {
    return normalizeResourceKey(trimmed);
  } catch {
    return null;
  }
}

/** Seller host for domain-style queries (agent trust origin param). */
export function protectOriginKeyFromUrl(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function protectOriginKeyFromOriginParam(origin: string): string | null {
  const trimmed = origin.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    return protectOriginKeyFromUrl(trimmed);
  }
  return trimmed.replace(/\/+$/, "").toLowerCase();
}