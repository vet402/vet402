import { canonicalNetworkId } from "@/lib/observatory/chains";
import { sellerDescription } from "@/lib/find/seller-text";

/** Same cap as GET /api/v1/find free seller_description (find-handler FREE_DESCRIPTION_CHARS). */
const FIND_FREE_DESCRIPTION_CHARS = 240;
import { catalogAcceptsOf, resourceHasPayTo } from "./accepts";
import type { DiscoveryResource, PaymentRequirements, Vet402DiscoveryExtension } from "./x402-types";
import { DISCOVERY_X402_VERSION } from "./x402-types";

export type CatalogDiscoveryRow = {
  resourceUrl: string;
  method: string | null;
  description: string | null;
  rawAccepts: unknown;
  declaredSchema: unknown;
  lastUpdated: string;
};

export type ResourceFilters = {
  type?: string | null;
  network?: string | null;
  payTo?: string | null;
  scheme?: string | null;
  extensions?: string | null;
};

function resourceType(url: string): string {
  return url.startsWith("mcp://") ? "mcp" : "http";
}

function payToEq(a: string, b: string): boolean {
  return a.startsWith("0x") && b.startsWith("0x") ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function acceptMatchesFilters(accepts: readonly PaymentRequirements[], f: ResourceFilters): boolean {
  if (f.network) {
    const want = canonicalNetworkId(f.network);
    if (!accepts.some((a) => canonicalNetworkId(a.network) === want)) return false;
  }
  if (f.payTo) {
    if (!accepts.some((a) => payToEq(a.payTo, f.payTo!))) return false;
  }
  if (f.scheme) {
    if (!accepts.some((a) => a.scheme === f.scheme)) return false;
  }
  return true;
}

function bazaarExtensions(method: string | null, declaredSchema: unknown): Record<string, unknown> | undefined {
  const schema = declaredSchema;
  if (schema === null || schema === undefined) {
    if (!method) return undefined;
  }
  const bazaar: Record<string, unknown> = {};
  if (schema !== null && schema !== undefined) bazaar.schema = schema;
  if (method) {
    bazaar.info = { input: { type: "http", method } };
  }
  return Object.keys(bazaar).length > 0 ? { bazaar } : undefined;
}

export function mapCatalogRowToDiscovery(
  row: CatalogDiscoveryRow,
  vet402: Vet402DiscoveryExtension,
  filters: ResourceFilters,
): DiscoveryResource | null {
  const accepts = catalogAcceptsOf(row.rawAccepts);
  if (accepts.length === 0 || !resourceHasPayTo(accepts)) return null;
  const type = resourceType(row.resourceUrl);
  if (filters.type && filters.type !== type) return null;
  if (!acceptMatchesFilters(accepts, filters)) return null;

  const extensions: Record<string, unknown> = {};
  const bazaar = bazaarExtensions(row.method, row.declaredSchema);
  if (bazaar) Object.assign(extensions, bazaar);
  const vet: Vet402DiscoveryExtension = {};
  if (vet402.recommendation) vet.recommendation = vet402.recommendation;
  if (vet402.delivered_30d !== undefined) vet.delivered_30d = vet402.delivered_30d;
  if (vet402.paid_attempts_30d !== undefined) vet.paid_attempts_30d = vet402.paid_attempts_30d;
  if (vet402.last_delivered_at !== undefined) vet.last_delivered_at = vet402.last_delivered_at;
  if (vet402.record_url) vet.record_url = vet402.record_url;
  if (Object.keys(vet).length > 0) extensions.vet402 = vet;

  if (filters.extensions && !(filters.extensions in extensions)) return null;

  const description = sellerDescription(row.description, FIND_FREE_DESCRIPTION_CHARS) ?? undefined;
  return {
    resource: row.resourceUrl,
    type,
    x402Version: DISCOVERY_X402_VERSION,
    accepts,
    lastUpdated: row.lastUpdated,
    ...(description ? { description } : {}),
    ...(Object.keys(extensions).length > 0 ? { extensions } : {}),
  };
}