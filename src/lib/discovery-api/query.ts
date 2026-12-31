import { canonicalNetworkId, isKnownNetworkFilterInput } from "@/lib/observatory/chains";
import { ignoredQuery } from "@/lib/api/ignored-query";
import { truncateDiscoverySearchQuery } from "./query-trim";

export const SEARCH_QUERY_MAX_LEN = 80;
export const SEARCH_DEFAULT_LIMIT = 10;
export const SEARCH_MAX_LIMIT = 10;

export const SEARCH_ALLOWED = [
  "query",
  "type",
  "network",
  "payTo",
  "scheme",
  "extensions",
  "limit",
  "cursor",
] as const;
export const RESOURCES_ALLOWED = ["type", "network", "payTo", "scheme", "extensions", "limit", "offset"] as const;

export type DiscoveryFilters = {
  type: string | null;
  network: string | null;
  payTo: string | null;
  scheme: string | null;
  extensions: string | null;
};

export type SearchQuery =
  | {
      ok: true;
      query: string;
      query_used: string | null;
      limit: number;
      limit_clamped: boolean;
      query_trimmed: boolean;
      filters: DiscoveryFilters;
      ignored: ReturnType<typeof ignoredQuery>;
    }
  | { ok: false; status: 400; body: Record<string, unknown> }
  | { ok: false; status: 503; body: Record<string, unknown> };

export type ResourcesQuery =
  | {
      ok: true;
      limit: number;
      limit_clamped: boolean;
      offset: number;
      filters: DiscoveryFilters;
      ignored: ReturnType<typeof ignoredQuery>;
    }
  | { ok: false; status: 400; body: Record<string, unknown> };

export const LEGACY_MAX_RESOURCES_LIMIT = 100;
export const MAX_RESOURCES_LIMIT = 1000;

function duplicateKeys(params: URLSearchParams): string | null {
  const seen = new Set<string>();
  for (const k of params.keys()) {
    if (seen.has(k)) return k;
    seen.add(k);
  }
  return null;
}

function parseSearchLimit(raw: string | null): number | "invalid" | "zero" | "clamped" {
  if (raw === null) return SEARCH_DEFAULT_LIMIT;
  if (!/^\d+$/.test(raw)) return "invalid";
  const n = Number(raw);
  if (n === 0) return "zero";
  if (n < 1) return "invalid";
  if (n > SEARCH_MAX_LIMIT) return "clamped";
  return n;
}

function parseResourcesLimit(raw: string | null): number | "invalid" | "zero" | "clamped" {
  if (raw === null) return MAX_RESOURCES_LIMIT;
  if (!/^\d+$/.test(raw)) return "invalid";
  const n = Number(raw);
  if (n === 0) return "zero";
  if (n < 1) return "invalid";
  if (n > MAX_RESOURCES_LIMIT) return "clamped";
  return n;
}

function parseFilters(params: URLSearchParams): DiscoveryFilters | "invalid" | "invalid_network" {
  let type: string | null = null;
  let network: string | null = null;
  let payTo: string | null = null;
  let scheme: string | null = null;
  let extensions: string | null = null;
  for (const [name, value] of params.entries()) {
    if (name === "type") {
      if (type !== null) return "invalid";
      type = value;
    } else if (name === "network") {
      if (network !== null) return "invalid";
      if (!isKnownNetworkFilterInput(value)) return "invalid_network";
      network = canonicalNetworkId(value);
    } else if (name === "payTo") {
      if (payTo !== null) return "invalid";
      payTo = value;
    } else if (name === "scheme") {
      if (scheme !== null) return "invalid";
      scheme = value;
    } else if (name === "extensions") {
      if (extensions !== null) return "invalid";
      extensions = value;
    }
  }
  return { type, network, payTo, scheme, extensions };
}

function invalidSearch(extra: Record<string, unknown> = {}): { ok: false; status: 400; body: Record<string, unknown> } {
  return { ok: false, status: 400, body: { error: "invalid_query", allowed: [...SEARCH_ALLOWED], ...extra } };
}

export function parseDiscoverySearchQuery(params: URLSearchParams): SearchQuery {
  const dup = duplicateKeys(params);
  if (dup) return invalidSearch({ message: `Query parameter ${dup} was sent more than once.` });

  const filterParse = parseFilters(params);
  if (filterParse === "invalid") return invalidSearch();
  if (filterParse === "invalid_network") {
    return { ok: false, status: 400, body: { error: "invalid_network" } };
  }

  const qRaw = params.get("query");
  if (qRaw === null) return invalidSearch({ expected: "query", message: "query is required." });
  const { query, trimmed: query_trimmed } = truncateDiscoverySearchQuery(qRaw);
  if (query.length < 3) {
    return invalidSearch({ expected: "query", message: "query must be at least 3 characters after trim." });
  }

  const limitParse = parseSearchLimit(params.get("limit"));
  if (limitParse === "invalid") {
    return invalidSearch({
      expected: "limit",
      message: `limit must be a whole number from 1 to ${SEARCH_MAX_LIMIT}, or left out for ${SEARCH_DEFAULT_LIMIT}.`,
    });
  }
  if (limitParse === "zero") {
    return invalidSearch({
      expected: "limit",
      message: `limit must be a whole number from 1 to ${SEARCH_MAX_LIMIT}, or left out for ${SEARCH_DEFAULT_LIMIT}.`,
    });
  }
  const limit_clamped = limitParse === "clamped";
  const limit = limit_clamped ? SEARCH_MAX_LIMIT : limitParse;

  const ignored = ignoredQuery(params, SEARCH_ALLOWED);
  return {
    ok: true,
    query,
    query_used: query_trimmed ? query : null,
    limit,
    limit_clamped,
    query_trimmed,
    filters: filterParse,
    ignored,
  };
}

export function parseDiscoveryResourcesQuery(params: URLSearchParams): ResourcesQuery {
  const dup = duplicateKeys(params);
  if (dup) {
    return {
      ok: false,
      status: 400,
      body: { error: "invalid_query", allowed: [...RESOURCES_ALLOWED], message: `Query parameter ${dup} was sent more than once.` },
    };
  }

  const filterParse = parseFilters(params);
  if (filterParse === "invalid") {
    return {
      ok: false,
      status: 400,
      body: { error: "invalid_query", allowed: [...RESOURCES_ALLOWED], message: "This route reads only the query parameters in allowed, each once." },
    };
  }
  if (filterParse === "invalid_network") {
    return { ok: false, status: 400, body: { error: "invalid_network" } };
  }

  const limitParse = parseResourcesLimit(params.get("limit"));
  if (limitParse === "invalid") {
    return {
      ok: false,
      status: 400,
      body: {
        error: "invalid_query",
        expected: "limit",
        allowed: [...RESOURCES_ALLOWED],
        message: `limit must be a whole number from 1 to ${MAX_RESOURCES_LIMIT}.`,
      },
    };
  }
  if (limitParse === "zero") {
    return {
      ok: false,
      status: 400,
      body: {
        error: "invalid_query",
        expected: "limit",
        allowed: [...RESOURCES_ALLOWED],
        message: `limit must be a whole number from 1 to ${MAX_RESOURCES_LIMIT}.`,
      },
    };
  }
  const limit_clamped = limitParse === "clamped";
  const limit = limit_clamped ? MAX_RESOURCES_LIMIT : limitParse;

  const offsetRaw = params.get("offset");
  let offset = 0;
  if (offsetRaw !== null) {
    if (!/^\d+$/.test(offsetRaw)) {
      return {
        ok: false,
        status: 400,
        body: { error: "invalid_query", expected: "offset", allowed: [...RESOURCES_ALLOWED], message: "offset must be a non-negative whole number." },
      };
    }
    offset = Number(offsetRaw);
  }

  const ignored = ignoredQuery(params, RESOURCES_ALLOWED);
  return { ok: true, limit, limit_clamped, offset, filters: filterParse, ignored };
}
