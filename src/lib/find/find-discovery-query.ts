import {
  CAPABILITY_TAGS_ALLOWLIST_URL,
  type CapabilityTagV1,
  validateCapabilityTagsInput,
} from "@/lib/discovery/capability-tags";
import { CALL_FILTER_QUERY_KEYS } from "@/lib/find/call-filter";
import { PAY_WITH_QUERY_KEYS } from "@/lib/find/pay-with";
import { protectRankingBlendEnabled } from "@/lib/protect/config";
import { protectTermsDisplayEnabled } from "@/lib/protect-terms/config";

export const FIND_QUERY_BASE = ["url", "q"] as const;
export const FIND_QUERY_DISCOVERY = ["protect_supported", "capability_tags"] as const;

/** Reason code when discovery filters are sent while PROTECT_RANKING_BLEND_ENABLED is off. */
export const FIND_DISCOVERY_FILTER_REASON_CODE = "protect_ranking_blend_disabled" as const;

function payOrCallFilterSent(searchParams: URLSearchParams): boolean {
  return (
    PAY_WITH_QUERY_KEYS.some((k) => searchParams.has(k)) || CALL_FILTER_QUERY_KEYS.some((k) => searchParams.has(k))
  );
}

/**
 * Query names permitted for this request (unknown names → 400 invalid_query).
 * termsOn は、戻る条件の絞り込みを読む口か。有料の find は読まないので false を渡す。
 */
export function allowedFindQueryKeys(searchParams: URLSearchParams, termsOn = protectTermsDisplayEnabled()): readonly string[] {
  const payCall = payOrCallFilterSent(searchParams)
    ? [...PAY_WITH_QUERY_KEYS, ...CALL_FILTER_QUERY_KEYS]
    : [];
  if (protectRankingBlendEnabled() || searchParams.has("capability_tags") || (!termsOn && searchParams.has("protect_supported"))) {
    return [...FIND_QUERY_BASE, ...FIND_QUERY_DISCOVERY, ...payCall];
  }
  // capability_tags は順位の切り替えのまま。戻る条件だけが入の間は、使えると案内しない。
  if (termsOn) return [...FIND_QUERY_BASE, "protect_supported", ...payCall];
  return [...FIND_QUERY_BASE, ...payCall];
}

/**
 * GET /api/v1/find が読む名前の全部。400 の allowed・断る条件・引数の案内が、この 1 つを読む。
 * 発見の絞り込み（protect_supported・capability_tags）は、使える時か、送られた時だけ入る。
 */
export function freeFindQueryKeys(searchParams: URLSearchParams): string[] {
  return [...new Set([...allowedFindQueryKeys(searchParams), ...PAY_WITH_QUERY_KEYS, ...CALL_FILTER_QUERY_KEYS, "network", "limit", "explain"])];
}

export type FindDiscoveryOptions = {
  /** Blend flag on: Protect-aware ranking and P1-4 alternative fields (spec §3.1(c)). */
  extended: boolean;
  /** Filters that narrow the listing set (protect_supported true or non-empty capability_tags). */
  filterActive: boolean;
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

/** Listing set is narrowed (not ranking-only). Spec §3.4(b) filters. */
export function findDiscoveryFilterActive(
  protectSupportedFilter: boolean,
  capabilityTagCount: number,
): boolean {
  if (!p14FindDiscoveryFiltersEnabled()) return false;
  return protectSupportedFilter || capabilityTagCount > 0;
}

/** @deprecated Use findDiscoveryFilterActive; kept for tests naming the filter-only gate. */
export function findDiscoveryExtendedActive(
  protectSupportedFilter: boolean,
  capabilityTagCount: number,
): boolean {
  return findDiscoveryFilterActive(protectSupportedFilter, capabilityTagCount);
}

export function mcpFindDiscoveryBlendEnabled(): boolean {
  return p14FindDiscoveryFiltersEnabled();
}

export function mcpFindDiscoveryFilterActive(input: {
  protect_supported?: boolean;
  capability_tags?: string[];
}): boolean {
  return findDiscoveryFilterActive(
    input.protect_supported === true,
    input.capability_tags?.length ?? 0,
  );
}

/** @deprecated Use mcpFindDiscoveryBlendEnabled or mcpFindDiscoveryFilterActive. */
export function mcpFindDiscoveryExtended(input: {
  protect_supported?: boolean;
  capability_tags?: string[];
}): boolean {
  return mcpFindDiscoveryBlendEnabled();
}

export function parseFindDiscoveryOptions(searchParams: URLSearchParams, termsOn = protectTermsDisplayEnabled()): FindDiscoveryParse {
  const blendOn = p14FindDiscoveryFiltersEnabled();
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
    if (!blendOn && !termsOn && parts && parts.length > 0) {
      return {
        ok: false,
        error: "discovery_filter_unavailable",
        reason_code: FIND_DISCOVERY_FILTER_REASON_CODE,
      };
    }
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

  const protectOnly = protectSupportedFilter && capabilityTags.length === 0;
  const filterRequested = protectSupportedFilter || capabilityTags.length > 0;
  const termsProtectOnlyOk = termsOn && protectOnly;
  if (!blendOn && filterRequested && !termsProtectOnlyOk) {
    return {
      ok: false,
      error: "discovery_filter_unavailable",
      reason_code: FIND_DISCOVERY_FILTER_REASON_CODE,
    };
  }

  if (termsProtectOnlyOk && !blendOn) {
    return {
      ok: true,
      options: { extended: false, filterActive: true, protectSupportedFilter: true, capabilityTags: [] },
    };
  }

  if (!blendOn) {
    return {
      ok: true,
      options: { extended: false, filterActive: false, protectSupportedFilter: false, capabilityTags: [] },
    };
  }

  const filterActive = findDiscoveryFilterActive(protectSupportedFilter, capabilityTags.length);

  return {
    ok: true,
    options: {
      extended: true,
      filterActive,
      protectSupportedFilter,
      capabilityTags,
    },
  };
}

export const FIND_CAPABILITY_TAGS_DOCS = CAPABILITY_TAGS_ALLOWLIST_URL;