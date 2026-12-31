import { DISCOVERY_X402_VERSION, type DiscoveryResourcesResponse } from "./x402-types";

/** Vercel の応答の上限（4.5 MB）より下。1 行の平均 1,560 バイトで 1,000 行が入る。 */
export const DISCOVERY_RESOURCES_MAX_BODY_BYTES = 4_000_000;

export function discoveryResourcesBodyBytes(body: DiscoveryResourcesResponse): number {
  return Buffer.byteLength(JSON.stringify(body), "utf8");
}

/** Drop trailing items until the JSON body fits (DISCOVERY_RESOURCES_MAX_BODY_BYTES). */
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
