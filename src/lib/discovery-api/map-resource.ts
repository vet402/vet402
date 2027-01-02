import { canonicalNetworkId } from "@/lib/observatory/chains";
import { hasInstructionText, sellerDescription } from "@/lib/find/seller-text";
import { declaredCallOf, type DeclaredCall } from "@/lib/find/declared-call";

/** Same cap as GET /api/v1/find free seller_description (find-handler FREE_DESCRIPTION_CHARS). */
const FIND_FREE_DESCRIPTION_CHARS = 240;
import { catalogAcceptsOf, resourceHasPayTo } from "./accepts";
import type { DescriptionFillSource } from "./description-fill";
import type { DiscoveryResource, PaymentRequirements, Vet402DiscoveryExtension } from "./x402-types";
import { DISCOVERY_X402_VERSION } from "./x402-types";

const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);

function httpMethod(v: string | null): string | null {
  if (!v) return null;
  const m = v.trim().toUpperCase();
  return HTTP_METHODS.has(m) ? m : null;
}

export type CatalogDiscoveryRow = {
  resourceUrl: string;
  method: string | null;
  description: string | null;
  /** Set when description was filled at read time (not stored in the catalog). */
  descriptionFillSource?: DescriptionFillSource;
  rawAccepts: unknown;
  declaredSchema: unknown;
  declaredInput: unknown;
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

/** Bazaar info.input from find's declaredCallOf; only when ready to send. */
function bazaarInfoInput(row: CatalogDiscoveryRow, forcedCall?: DeclaredCall | null): Record<string, unknown> | undefined {
  const method = httpMethod(row.method);
  if (!method) return undefined;
  const call =
    forcedCall !== undefined
      ? forcedCall
      : declaredCallOf({
          url: row.resourceUrl,
          method,
          declared: { declaredSchema: row.declaredSchema, declaredInput: row.declaredInput },
        });
  if (!call?.ready) return undefined;
  const input: Record<string, unknown> = { method };
  if (call.query && Object.keys(call.query).length > 0) input.queryParams = call.query;
  if (call.body !== null && call.body !== undefined) input.body = call.body;
  if (hasInstructionText(JSON.stringify(input))) return undefined;
  return input;
}

function bazaarExtensions(row: CatalogDiscoveryRow): Record<string, unknown> | undefined {
  const input = bazaarInfoInput(row);
  if (!input) return undefined;
  return { bazaar: { info: { input } } };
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
  const bazaar = bazaarExtensions(row);
  if (bazaar) Object.assign(extensions, bazaar);
  const vet: Vet402DiscoveryExtension = {};
  if (vet402.recommendation) vet.recommendation = vet402.recommendation;
  if (vet402.delivered_30d !== undefined) vet.delivered_30d = vet402.delivered_30d;
  if (vet402.paid_attempts_30d !== undefined) vet.paid_attempts_30d = vet402.paid_attempts_30d;
  if (vet402.last_delivered_at !== undefined) vet.last_delivered_at = vet402.last_delivered_at;
  if (vet402.last_delivered_l2_schema !== undefined) vet.last_delivered_l2_schema = vet402.last_delivered_l2_schema;
  if (vet402.record_url) vet.record_url = vet402.record_url;
  if (row.descriptionFillSource) vet.description_source = row.descriptionFillSource;
  if (Object.keys(vet).length > 0) extensions.vet402 = vet;

  if (filters.extensions && !Object.hasOwn(extensions, filters.extensions)) return null;

  const description = sellerDescription(row.description, FIND_FREE_DESCRIPTION_CHARS) ?? undefined;
  return {
    resource: row.resourceUrl,
    type,
    x402Version: DISCOVERY_X402_VERSION,
    accepts,
    lastUpdated: row.lastUpdated,
    // AgentKit 0.10.4 は v2 の説明を metadata.description だけから読み、無い行を捨てる（PayAI も両方に置く）。
    ...(description ? { description, metadata: { description } } : {}),
    ...(Object.keys(extensions).length > 0 ? { extensions } : {}),
  };
}

/** Tests: inject a declared call without going through declaredCallOf (sanitization regression). */
export function discoveryBazaarInfoInputForTest(row: CatalogDiscoveryRow, call: DeclaredCall): Record<string, unknown> | undefined {
  return bazaarInfoInput(row, call);
}

/** Filters for discovery search after find (network is applied in find, not here). */
export function searchPostFilters(filters: ResourceFilters): ResourceFilters {
  return { ...filters, network: null };
}
