import { canonicalNetworkId, isKnownNetworkFilterInput } from "@/lib/observatory/chains";
import { FIND_LIMIT_MAX } from "@/lib/find/rank";
import { ignoredQuery } from "@/lib/api/ignored-query";

export const SEARCH_ALLOWED = ["query", "type", "network", "payTo", "scheme", "extensions", "limit", "cursor"] as const;
export const RESOURCES_ALLOWED = ["type", "network", "payTo", "scheme", "extensions", "limit", "offset"] as const;

export type DiscoveryFilters = {
  type: string | null;
  network: string | null;
  payTo: string | null;
  scheme: string | null;
  extensions: string | null;
};

export type SearchQuery =
  | { ok: true; query: string; limit: number | null; filters: DiscoveryFilters; ignored: ReturnType<typeof ignoredQuery> }
  | { ok: false; status: 400; body: Record<string, unknown> }
  | { ok: false; status: 503; body: Record<string, unknown> };

export type ResourcesQuery =
  | { ok: true; limit: number; offset: number; filters: DiscoveryFilters; ignored: ReturnType<typeof ignoredQuery> }
  | { ok: false; status: 400; body: Record<string, unknown> };

const MAX_RESOURCES_LIMIT = 100;

function duplicateKeys(params: URLSearchParams): string | null {
  const seen = new Set<string>();
  for (const k of params.keys()) {
    if (seen.has(k)) return k;
    seen.add(k);
  }
  return null;
}

function parseLimit(raw: string | null, label: "limit"): number | null | "invalid" | "zero" {
  if (raw === null) return null;
  if (!/^\d+$/.test(raw)) return "invalid";
  const n = Number(raw);
  if (n === 0) return "zero";
  if (n < 1 || n > FIND_LIMIT_MAX) return "invalid";
  return n;
}

function parseResourcesLimit(raw: string | null): number | "invalid" | "zero" {
  if (raw === null) return MAX_RESOURCES_LIMIT;
  if (!/^\d+$/.test(raw)) return "invalid";
  const n = Number(raw);
  if (n === 0) return "zero";
  if (n < 1 || n > MAX_RESOURCES_LIMIT) return "invalid";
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

function invalid(extra: Record<string, unknown> = {}): { ok: false; status: 400; body: Record<string, unknown> } {
  return { ok: false, status: 400, body: { error: "invalid_query", allowed: [...SEARCH_ALLOWED], ...extra } };
}

export function parseDiscoverySearchQuery(params: URLSearchParams): SearchQuery {
  const dup = duplicateKeys(params);
  if (dup) return invalid({ message: `Query parameter ${dup} was sent more than once.` });

  for (const name of params.keys()) {
    if (!(SEARCH_ALLOWED as readonly string[]).includes(name)) {
      return invalid({
        not_read: ignoredQuery(params, SEARCH_ALLOWED).slice(0, 10),
        message: "This route reads only the query parameters in allowed, each once.",
      });
    }
  }

  const filterParse = parseFilters(params);
  if (filterParse === "invalid") return invalid();
  if (filterParse === "invalid_network") {
    return { ok: false, status: 400, body: { error: "invalid_network" } };
  }

  const qRaw = params.get("query");
  if (qRaw === null) return invalid({ expected: "query", message: "query is required." });
  const query = qRaw.trim();
  if (query.length < 3 || query.length > 80) return invalid({ expected: "query", message: "query must be 3 to 80 characters after trim." });

  const limit = parseLimit(params.get("limit"), "limit");
  if (limit === "invalid") {
    return invalid({
      expected: "limit",
      message: `limit must be a whole number from 1 to ${FIND_LIMIT_MAX}, or left out.`,
    });
  }
  if (limit === "zero") {
    return invalid({ expected: "limit", message: `limit must be a whole number from 1 to ${FIND_LIMIT_MAX}, or left out.` });
  }

  const ignored = ignoredQuery(params, SEARCH_ALLOWED);
  return { ok: true, query, limit, filters: filterParse, ignored };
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

  for (const name of params.keys()) {
    if (!(RESOURCES_ALLOWED as readonly string[]).includes(name)) {
      return {
        ok: false,
        status: 400,
        body: {
          error: "invalid_query",
          allowed: [...RESOURCES_ALLOWED],
          not_read: ignoredQuery(params, RESOURCES_ALLOWED).slice(0, 10),
          message: "This route reads only the query parameters in allowed, each once.",
        },
      };
    }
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

  const limit = parseResourcesLimit(params.get("limit"));
  if (limit === "invalid") {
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
  if (limit === "zero") {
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
  return { ok: true, limit, offset, filters: filterParse, ignored };
}