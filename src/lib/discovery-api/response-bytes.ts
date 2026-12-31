import { BAZAAR_DELIVERY_MAX_BODY_BYTES } from "@/lib/delivery/bazaar-field";
import { DISCOVERY_X402_VERSION, type DiscoveryResourcesResponse } from "./x402-types";

export const DISCOVERY_RESOURCES_MAX_BODY_BYTES = BAZAAR_DELIVERY_MAX_BODY_BYTES;

export function discoveryResourcesBodyBytes(body: DiscoveryResourcesResponse): number {
  return Buffer.byteLength(JSON.stringify(body), "utf8");
}

/** Drop trailing items until the JSON body fits (same 2 MiB cap as Bazaar delivery annotate). */
export function fitDiscoveryResourcesPage(
  items: DiscoveryResourcesResponse["items"],
  pagination: DiscoveryResourcesResponse["pagination"],
  extra?: Record<string, unknown>,
): DiscoveryResourcesResponse {
  let slice = items;
  while (slice.length > 0) {
    const body: DiscoveryResourcesResponse & Record<string, unknown> = {
      x402Version: DISCOVERY_X402_VERSION,
      items: slice,
      pagination,
      ...extra,
    };
    if (discoveryResourcesBodyBytes(body) <= DISCOVERY_RESOURCES_MAX_BODY_BYTES) return body;
    slice = slice.slice(0, -1);
  }
  return {
    x402Version: DISCOVERY_X402_VERSION,
    items: [],
    pagination,
    ...extra,
  };
}