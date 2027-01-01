import { getDb } from "@/lib/db/client";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { protectTermsDisplayEnabled, protectTermsFetchEnabled } from "./config";
import { FIND_NONE_WITH_PROTECT_TERMS, FIND_PROTECT_TERMS_UNAVAILABLE, protectTermsFindPreview } from "./copy";
import { readListingL0ProtectNotes } from "./l0-latest";
import { matchProtectTerms, type OriginTrust } from "./match";
import { originTrustFromSnapshot, readProtectTermsForDisplay } from "./read";

/** What a find row must carry to be matched. Paid and untested rows both do. */
export type TermsRow = { url: string; method?: string | null; observatoryId: string };

export type ProtectFindFilterResult<T extends TermsRow = TermsRow> =
  | { ok: true; listings: T[]; previews: Map<string, ReturnType<typeof protectTermsFindPreview>> }
  | { ok: false; kind: "unavailable" }
  | { ok: false; kind: "empty" };

export class ProtectTermsFindUnavailableError extends Error {
  readonly code = "protect_terms_unavailable" as const;
  constructor() {
    super("protect terms snapshot unreadable");
    this.name = "ProtectTermsFindUnavailableError";
  }
}

export type ListingVerdict = {
  recommendation: "ALLOW" | "WARN" | "BLOCK" | null;
  notInCatalog: boolean;
  payToFlags: number;
  fullUrlNeeded: boolean;
};

export function findListingVerdict(check: {
  recommendation: "ALLOW" | "WARN" | "BLOCK" | null;
  not_in_catalog?: boolean;
  pay_to_flags?: readonly unknown[];
  full_url_needed?: boolean;
} | null): ListingVerdict {
  return {
    recommendation: check ? check.recommendation : null,
    // A check that was not read counts as no listing, so nothing is shown beside it.
    notInCatalog: check === null || check.not_in_catalog === true,
    payToFlags: check?.pay_to_flags?.length ?? 0,
    fullUrlNeeded: check?.full_url_needed === true,
  };
}

/** 判定を読む前の絞り込みに渡す。判定で落とすのは、並べた後の2回目。 */
export const BEFORE_VERDICT: ListingVerdict = { recommendation: "ALLOW", notInCatalog: false, payToFlags: 0, fullUrlNeeded: false };

function originOf(url: string): string | null {
  try {
    return new URL(url.trim()).origin;
  } catch {
    return null;
  }
}

/** Narrow a pool when protect_supported=true and PROTECT_TERMS_ENABLED (ordering unchanged). */
export async function filterFindListingsByProtectTerms<T extends TermsRow>(
  listings: T[],
  nowMs: number,
  verdictOf: (row: T) => ListingVerdict,
  askedNetwork: string | null,
): Promise<ProtectFindFilterResult<T>> {
  if (!protectTermsDisplayEnabled()) {
    return { ok: true, listings, previews: new Map() };
  }
  if (!protectTermsFetchEnabled()) return { ok: false, kind: "unavailable" };
  const read = await readProtectTermsForDisplay(nowMs);
  if (!read) return { ok: false, kind: "unavailable" };
  if (!read.ok) return { ok: false, kind: read.kind === "unreadable" ? "unavailable" : "empty" };
  if (read.row.terms.items.length === 0) return { ok: false, kind: "empty" };
  const db = getDb();
  if (!db) return { ok: false, kind: "unavailable" };
  // 掲載の全部から選ぶので、控えに無い店はデータベースを読む前に外す。
  const onRecord = new Set(read.row.terms.items.map((i) => i.origin));
  const candidates = listings.filter((l) => {
    const origin = originOf(l.url);
    return origin !== null && onRecord.has(origin);
  });
  if (candidates.length === 0) return { ok: false, kind: "empty" };
  let notes: Awaited<ReturnType<typeof readListingL0ProtectNotes>>;
  try {
    notes = await readListingL0ProtectNotes(
      db,
      candidates.map((l) => ({ url: l.url, method: l.method ?? null })),
    );
  } catch {
    return { ok: false, kind: "unavailable" };
  }
  const kept: T[] = [];
  const previews = new Map<string, ReturnType<typeof protectTermsFindPreview>>();
  for (const row of candidates) {
    const verdict = verdictOf(row);
    const origin = originOf(row.url)!;
    const probe = notes.get(`${row.url.trim()} ${(row.method ?? "GET").toUpperCase()}`);
    if (!probe) continue;
    const trust: OriginTrust | null = originTrustFromSnapshot(read.row.originTrust, origin);
    const matched = matchProtectTerms({
      terms: read.row.terms,
      trust,
      listing: { url: row.url.trim(), method: (row.method ?? "GET").toUpperCase() },
      probe: { probedAtMs: probe.probedAtMs, mark: probe.mark },
      answer: {
        recommendation: verdict.recommendation,
        notInCatalog: verdict.notInCatalog,
        payToFlags: verdict.payToFlags,
        fullUrlNeeded: verdict.fullUrlNeeded,
      },
      askedNetwork: askedNetwork ?? undefined,
      nowMs,
    });
    if (!matched) continue;
    kept.push(row);
    previews.set(row.observatoryId, protectTermsFindPreview(matched));
  }
  if (kept.length === 0) return { ok: false, kind: "empty" };
  return { ok: true, listings: kept, previews };
}

/** The five fields for the rows a plain find already chose. Drops no row, and a failed read only leaves the fields out. */
export async function protectPreviewsForRows<T extends TermsRow>(
  rows: T[],
  nowMs: number,
  verdictOf: (row: T) => ListingVerdict,
  askedNetwork: string | null,
): Promise<Map<string, ProtectTermsFindPreview>> {
  try {
    const shown = await filterFindListingsByProtectTerms(rows, nowMs, verdictOf, askedNetwork);
    return shown.ok ? shown.previews : new Map();
  } catch (error) {
    logServerErrorSafe("protect_terms.find", error);
    return new Map();
  }
}

export function protectTermsFindNoMatchBody() {
  return { no_match: { reason: FIND_NONE_WITH_PROTECT_TERMS.reason, message: FIND_NONE_WITH_PROTECT_TERMS.message } };
}

export function protectTermsFindUnavailableBody() {
  return FIND_PROTECT_TERMS_UNAVAILABLE;
}

export function isSubsequence<T>(subset: readonly T[], full: readonly T[], same: (a: T, b: T) => boolean): boolean {
  let j = 0;
  for (let i = 0; i < full.length && j < subset.length; i++) {
    if (same(subset[j]!, full[i]!)) j++;
  }
  return j === subset.length;
}

export type ProtectTermsFindPreview = ReturnType<typeof protectTermsFindPreview>;
