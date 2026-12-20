import type { RegistryLoadResult } from "@/lib/protect/registry-snapshot";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { isListingProtectSupported, loadProtectRegistryForSellers } from "@/lib/protect/seller-origins";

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

/**
 * Inputs for one protect registry lookup. Host comes from canonical_url when present, else inputUrl.
 * pay_to prefers verified_terms, then catalog endpoint pay_to (find has no verified_terms).
 */
export type ListingRegistrationResolveInput = {
  inputUrl: string;
  canonicalUrl?: string | null;
  verifiedPayTo?: string | null;
  endpointPayTo?: string | null;
};

export function listingRegistrationLookupMaterial(input: ListingRegistrationResolveInput): {
  listingUrl: string;
  payTo: string | null;
} {
  const canonical = input.canonicalUrl?.trim() || null;
  const listingUrl = canonical ?? input.inputUrl;
  const raw = input.verifiedPayTo ?? input.endpointPayTo ?? null;
  const payTo = typeof raw === "string" && raw.trim() ? raw.trim().toLowerCase() : null;
  return { listingUrl, payTo };
}

/** Single 3-valued registration verdict for check, safe_pay_plan, and find. */
export function resolveListingRegistration(
  registry: RegistryLoadResult,
  input: ListingRegistrationResolveInput,
): SellerProtectRegistrationStatus {
  if (registry.ok === false) return "unavailable";
  const { listingUrl, payTo } = listingRegistrationLookupMaterial(input);
  return isListingProtectSupported(registry, listingUrl, payTo) ? "registered" : "not_registered";
}

/** find / MCP listing rows: no verified_terms; endpoint pay_to only (§3.3 protect_supported filter). */
export function resolveFindListingRegistration(
  registry: RegistryLoadResult,
  listing: { url: string; payTo?: string | null },
): SellerProtectRegistrationStatus {
  return resolveListingRegistration(registry, {
    inputUrl: listing.url,
    endpointPayTo: listing.payTo ?? null,
  });
}

export function listingProtectRegistrationStatus(
  loaded: SellerProtectRegistration,
  input: ListingRegistrationResolveInput,
): SellerProtectRegistrationStatus {
  return resolveListingRegistration(loaded.registry, input);
}

/** Legacy boolean gate: only explicit registry match counts as supported. */
export function protectSupportedFromListingRegistration(status: SellerProtectRegistrationStatus): boolean {
  return status === "registered";
}