import { isCapabilityTagV1, type CapabilityTagV1 } from "@/lib/discovery/capability-tags";

export type CapabilityTaggedListing = {
  capabilityTags?: readonly string[] | null;
};

/**
 * Path segments and descriptions are seller-controlled. Tags come only from
 * operator-assigned listing rows.
 */
export function inferCapabilityTags(_url: string, _description: string | null): CapabilityTagV1[] {
  return [];
}

/** Listing tags are the operator-assigned vocabulary only. Unknown tokens are dropped. */
export function registeredCapabilityTags(listing: CapabilityTaggedListing): CapabilityTagV1[] {
  const raw = listing.capabilityTags ?? [];
  const tags: CapabilityTagV1[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const tag = item.trim().toLowerCase();
    if (isCapabilityTagV1(tag) && !tags.includes(tag)) tags.push(tag);
  }
  return tags;
}

export function listingMatchesCapabilityTags(
  listing: CapabilityTaggedListing,
  required: readonly CapabilityTagV1[],
): boolean {
  if (required.length === 0) return true;
  const have = new Set(registeredCapabilityTags(listing));
  return required.every((t) => have.has(t));
}

/** Public find fields. Null tags mean the operator table could not be read. */
export function capabilityTagsPublicFields(listing: CapabilityTaggedListing): {
  capability_tags: CapabilityTagV1[] | null;
  capability_tags_reason?: "capability_tags_unavailable";
} {
  if (listing.capabilityTags === null) {
    return { capability_tags: null, capability_tags_reason: "capability_tags_unavailable" };
  }
  return { capability_tags: registeredCapabilityTags(listing) };
}
