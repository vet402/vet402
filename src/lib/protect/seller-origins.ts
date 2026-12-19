import type { RegistryLoadResult } from "@/lib/protect/registry-snapshot";
import { isOriginRegistered, loadProtectRegistry } from "@/lib/protect/registry-snapshot";

/** Normalize protect bridge origin and listing host for comparison. */
export function normalizeProtectOrigin(origin: string): string {
  const t = origin.trim().toLowerCase();
  try {
    if (t.startsWith("https://") || t.startsWith("http://")) {
      return new URL(t).hostname.toLowerCase();
    }
  } catch {
    /* bare host */
  }
  return t.replace(/\/$/, "");
}

export function hostOfListingUrl(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export async function loadProtectRegistryForSellers(): Promise<RegistryLoadResult> {
  return loadProtectRegistry();
}

/** Signed registry origin must match listing host and pay_to must match deliveryKey. */
export function isListingProtectSupported(
  registry: RegistryLoadResult,
  listingUrl: string,
  payTo: string | null | undefined,
): boolean {
  if (registry.ok === false) return false;
  const host = hostOfListingUrl(listingUrl);
  if (!host) return false;
  return isOriginRegistered(registry.active, host, payTo, listingUrl);
}

/** @deprecated tests only — prefer isListingProtectSupported with registry load. */
export async function loadProtectRegisteredHosts(): Promise<Set<string>> {
  const reg = await loadProtectRegistry();
  if (reg.ok === false) return new Set();
  return new Set(reg.active.keys());
}

export function isProtectSupportedHost(host: string | null, registered: ReadonlySet<string>): boolean {
  if (!host) return false;
  return registered.has(host.toLowerCase());
}