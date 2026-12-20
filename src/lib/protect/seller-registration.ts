import type { RegistryLoadResult } from "@/lib/protect/registry-snapshot";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { hostOfListingUrl, isListingProtectSupported, loadProtectRegistryForSellers } from "@/lib/protect/seller-origins";

/** One registry read per request: registered, not on registry, or unreadable (throw or ok:false). */
export type SellerProtectRegistrationStatus = "registered" | "not_registered" | "unavailable";

export type SellerProtectRegistration = {
  registry: RegistryLoadResult;
};

const UNAVAILABLE_REGISTRY: RegistryLoadResult = { ok: false, reason: "unavailable" };

/** protect_supported find cannot treat an unreadable registry as zero matches. */
export class ProtectRegistryUnavailableError extends Error {
  readonly code = "bridge_unavailable" as const;
  constructor() {
    super("protect registry is unavailable");
    this.name = "ProtectRegistryUnavailableError";
  }
}

export async function loadSellerProtectRegistration(
  load: () => Promise<RegistryLoadResult> = loadProtectRegistryForSellers,
): Promise<SellerProtectRegistration> {
  try {
    const registry = await load();
    return { registry };
  } catch (error) {
    logServerErrorSafe("protect_registry_load", error);
    return { registry: UNAVAILABLE_REGISTRY };
  }
}

export function listingProtectRegistrationStatus(
  loaded: SellerProtectRegistration,
  listingUrl: string,
  payTo: string | null | undefined,
): SellerProtectRegistrationStatus {
  if (loaded.registry.ok === false) return "unavailable";
  return isListingProtectSupported(loaded.registry, listingUrl, payTo) ? "registered" : "not_registered";
}

/** Legacy boolean gate: only explicit registry match counts as supported. */
export function protectSupportedFromListingRegistration(status: SellerProtectRegistrationStatus): boolean {
  return status === "registered";
}

export function sellerOriginFromListingUrl(listingUrl: string, canonicalUrl: string | null): string | null {
  try {
    const u = new URL(canonicalUrl ?? listingUrl);
    return u.hostname.toLowerCase();
  } catch {
    return hostOfListingUrl(listingUrl);
  }
}