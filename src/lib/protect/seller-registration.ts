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
 * Full listing material for one protect registry lookup. Host comes from canonical_url when present,
 * else inputUrl. pay_to prefers verified_terms, then catalog endpoint pay_to (empty or whitespace skips).
 */
export type ListingRegistrationMaterial = {
  inputUrl: string;
  canonicalUrl?: string | null;
  verifiedTermsPayTo?: string | null;
  endpointPayTo?: string | null;
};

/** @deprecated use ListingRegistrationMaterial */
export type ListingRegistrationResolveInput = ListingRegistrationMaterial & {
  verifiedPayTo?: string | null;
};

function normalizedPayToField(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.toLowerCase() : null;
}

function effectiveRegistrationPayTo(
  verifiedTermsPayTo: string | null | undefined,
  endpointPayTo: string | null | undefined,
): string | null {
  const verified = normalizedPayToField(verifiedTermsPayTo);
  if (verified) return verified;
  return normalizedPayToField(endpointPayTo);
}

export function resolvedListingRegistrationKeys(material: ListingRegistrationMaterial): {
  listingUrl: string;
  payTo: string | null;
} {
  const canonical = material.canonicalUrl?.trim() || null;
  const listingUrl = canonical ?? material.inputUrl;
  const payTo = effectiveRegistrationPayTo(material.verifiedTermsPayTo, material.endpointPayTo);
  return { listingUrl, payTo };
}

export function listingRegistrationMaterialForCheck(input: {
  inputUrl: string;
  canonicalUrl: string | null | undefined;
  verifiedTermsPayTo: string | null | undefined;
  catalogPayTo: string | null | undefined;
}): ListingRegistrationMaterial {
  return {
    inputUrl: input.inputUrl,
    canonicalUrl: input.canonicalUrl,
    verifiedTermsPayTo: input.verifiedTermsPayTo,
    endpointPayTo: input.catalogPayTo,
  };
}

export function listingRegistrationResolveInput(
  material: ListingRegistrationMaterial,
): ListingRegistrationResolveInput {
  const verified = material.verifiedTermsPayTo ?? null;
  return {
    inputUrl: material.inputUrl,
    canonicalUrl: material.canonicalUrl,
    verifiedTermsPayTo: verified,
    endpointPayTo: material.endpointPayTo,
    verifiedPayTo: verified,
  };
}

export function listingRegistrationLookupMaterial(input: ListingRegistrationResolveInput): {
  listingUrl: string;
  payTo: string | null;
} {
  return resolvedListingRegistrationKeys({
    inputUrl: input.inputUrl,
    canonicalUrl: input.canonicalUrl,
    verifiedTermsPayTo: input.verifiedTermsPayTo ?? input.verifiedPayTo,
    endpointPayTo: input.endpointPayTo,
  });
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
  return resolveListingRegistration(
    registry,
    listingRegistrationResolveInput({
      inputUrl: listing.url,
      canonicalUrl: listing.url,
      verifiedTermsPayTo: null,
      endpointPayTo: listing.payTo ?? null,
    }),
  );
}

export function listingProtectRegistrationStatus(
  loaded: SellerProtectRegistration,
  material: ListingRegistrationMaterial,
): SellerProtectRegistrationStatus {
  return resolveListingRegistration(loaded.registry, listingRegistrationResolveInput(material));
}

/** Legacy boolean gate: only explicit registry match counts as supported. */
export function protectSupportedFromListingRegistration(status: SellerProtectRegistrationStatus): boolean {
  return status === "registered";
}