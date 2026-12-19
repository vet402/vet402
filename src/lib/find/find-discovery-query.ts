import {
  CAPABILITY_TAGS_ALLOWLIST_URL,
  type CapabilityTagV1,
  validateCapabilityTagsInput,
} from "@/lib/discovery/capability-tags";
import { protectRankingBlendEnabled } from "@/lib/protect/config";

export const FIND_QUERY_BASE = ["url", "q"] as const;
export const FIND_QUERY_DISCOVERY = ["protect_supported", "capability_tags"] as const;

/** Reason code when discovery filters are sent while PROTECT_RANKING_BLEND_ENABLED is off. */
export const FIND_DISCOVERY_FILTER_REASON_CODE = "protect_ranking_blend_disabled" as const;

/** Query names permitted for this request (unknown names → 400 invalid_query). */
export function allowedFindQueryKeys(searchParams: URLSearchParams): readonly string[] {
  if (protectRankingBlendEnabled()) return [...FIND_QUERY_BASE, ...FIND_QUERY_DISCOVERY];
  for (const key of FIND_QUERY_DISCOVERY) {
    if (searchParams.has(key)) return [...FIND_QUERY_BASE, ...FIND_QUERY_DISCOVERY];
  }
  return [...FIND_QUERY_BASE];
}

export type FindDiscoveryOptions = {
  /** P1-4 find discovery fields, filters, and Protect-aware ranking are active. */
  extended: boolean;
  protectSupportedFilter: boolean;
  capabilityTags: CapabilityTagV1[];
};

export type FindDiscoveryParse =
  | { ok: true; options: FindDiscoveryOptions }
  | { ok: false; error: "invalid_query"; field: "protect_supported" }
  | { ok: false; error: "invalid_capability_tag"; unknown: string[]; unknown_count: number }
  | { ok: false; error: "discovery_filter_unavailable"; reason_code: typeof FIND_DISCOVERY_FILTER_REASON_CODE };

function parseCapabilityTagsParam(raw: string | null): string[] | undefined {
  if (raw === null) return undefined;
  const parts = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return parts;
}

/** P1-4 find discovery filters and extra response fields (PROTECT_RANKING_BLEND_ENABLED). */
export function p14FindDiscoveryFiltersEnabled(): boolean {
  return protectRankingBlendEnabled();
}

/** Extended ranking and extra fields run only when P1-4 discovery is on and a value actually filters. */
export function findDiscoveryExtendedActive(
  protectSupportedFilter: boolean,
  capabilityTagCount: number,
): boolean {
  if (!p14FindDiscoveryFiltersEnabled()) return false;
  return protectSupportedFilter || capabilityTagCount > 0;
}

export function mcpFindDiscoveryExtended(input: {
  protect_supported?: boolean;
  capability_tags?: string[];
}): boolean {
  return findDiscoveryExtendedActive(
    input.protect_supported === true,
    input.capability_tags?.length ?? 0,
  );
}

export function parseFindDiscoveryOptions(searchParams: URLSearchParams): FindDiscoveryParse {
  const filtersEnabled = p14FindDiscoveryFiltersEnabled();
  const hasProtect = searchParams.has("protect_supported");
  const hasTags = searchParams.has("capability_tags");

  let protectSupportedFilter = false;
  if (hasProtect) {
    const v = searchParams.get("protect_supported")?.trim().toLowerCase();
    if (v === "true") protectSupportedFilter = true;
    else if (v === "false" || v === "") protectSupportedFilter = false;
    else return { ok: false, error: "invalid_query", field: "protect_supported" };
  }

  let capabilityTags: CapabilityTagV1[] = [];
  if (hasTags) {
    const parts = parseCapabilityTagsParam(searchParams.get("capability_tags"));
    const tagCheck = validateCapabilityTagsInput(parts);
    if (!tagCheck.ok) {
      return {
        ok: false,
        error: "invalid_capability_tag",
        unknown: tagCheck.unknown,
        unknown_count: tagCheck.unknown_count,
      };
    }
    capabilityTags = tagCheck.tags;
  }

  const filterRequested = protectSupportedFilter || capabilityTags.length > 0;
  if (!filtersEnabled && filterRequested) {
    return {
      ok: false,
      error: "discovery_filter_unavailable",
      reason_code: FIND_DISCOVERY_FILTER_REASON_CODE,
    };
  }

  if (!filtersEnabled) {
    return {
      ok: true,
      options: { extended: false, protectSupportedFilter: false, capabilityTags: [] },
    };
  }

  const extended = findDiscoveryExtendedActive(protectSupportedFilter, capabilityTags.length);

  return {
    ok: true,
    options: {
      extended,
      protectSupportedFilter,
      capabilityTags,
    },
  };
}

export const FIND_CAPABILITY_TAGS_DOCS = CAPABILITY_TAGS_ALLOWLIST_URL;