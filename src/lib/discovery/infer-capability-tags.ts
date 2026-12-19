import { CAPABILITY_TAGS_V1, isCapabilityTagV1, type CapabilityTagV1 } from "@/lib/discovery/capability-tags";

/**
 * Attach a vocabulary tag only when that tag equals one URL path segment.
 * Spec 3.4(b) lists the 16 tags and does not define generic needles such as "search".
 */
export function inferCapabilityTags(url: string, _description: string | null): CapabilityTagV1[] {
  let pathname = "";
  try {
    pathname = new URL(url).pathname.toLowerCase();
  } catch {
    return [];
  }
  const segments = new Set(pathname.split("/").filter(Boolean));
  return CAPABILITY_TAGS_V1.filter((tag) => segments.has(tag) && isCapabilityTagV1(tag));
}

/** Listing tags are the registered vocabulary only. Unknown tokens are dropped. */
export function registeredCapabilityTags(url: string, description: string | null): CapabilityTagV1[] {
  return inferCapabilityTags(url, description).filter(isCapabilityTagV1);
}

export function listingMatchesCapabilityTags(
  url: string,
  description: string | null,
  required: readonly CapabilityTagV1[],
): boolean {
  if (required.length === 0) return true;
  const have = new Set(registeredCapabilityTags(url, description));
  return required.every((t) => have.has(t));
}
