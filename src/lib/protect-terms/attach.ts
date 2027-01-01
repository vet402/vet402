// Attach protect_terms after the verdict is fixed. Does not import decision modules.
import { getDb } from "@/lib/db/client";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import { protectTermsDisplayEnabled } from "./config";
import { CHECK_WITH_PROTECT_TERMS_MAX_BYTES, protectTermsJ1 } from "./copy";
import { readListingL0ProtectNotes } from "./l0-latest";
import { matchProtectTerms, type OriginTrust, type ProtectTermsMatch } from "./match";
import { originTrustFromSnapshot, readProtectTermsForDisplay } from "./read";

export type ProtectCheckAttachInput = {
  canonicalUrl: string | null;
  method: string | null;
  recommendation: string | null;
  notInCatalog: boolean;
  payToFlagsCount: number;
  fullUrlNeeded: boolean;
  askedNetwork?: string | null;
  nowMs?: number;
};

function answerFieldsOf(input: ProtectCheckAttachInput) {
  return {
    recommendation: input.recommendation,
    notInCatalog: input.notInCatalog,
    payToFlags: input.payToFlagsCount,
    fullUrlNeeded: input.fullUrlNeeded,
  };
}

export async function matchProtectTermsForListing(input: ProtectCheckAttachInput): Promise<ProtectTermsMatch | null> {
  if (!protectTermsDisplayEnabled()) return null;
  const url = input.canonicalUrl?.trim();
  const method = input.method?.trim();
  if (!url || !method) return null;

  const read = await readProtectTermsForDisplay(input.nowMs);
  if (!read || !read.ok || read.row.terms.items.length === 0) return null;

  const db = getDb();
  if (!db) return null;
  let notes: Awaited<ReturnType<typeof readListingL0ProtectNotes>>;
  try {
    notes = await readListingL0ProtectNotes(db, [{ url, method }]);
  } catch {
    return null;
  }
  const note = notes.get(`${url} ${method.toUpperCase()}`);
  if (!note) return null;

  const listingOrigin = new URL(url).origin;
  const trust: OriginTrust | null = originTrustFromSnapshot(read.row.originTrust, listingOrigin);

  return matchProtectTerms({
    terms: read.row.terms,
    trust,
    listing: { url, method },
    probe: { probedAtMs: note.probedAtMs, mark: note.mark },
    answer: answerFieldsOf(input),
    askedNetwork: input.askedNetwork,
    nowMs: input.nowMs ?? Date.now(),
  });
}

export async function attachProtectTermsToCheck<T extends Record<string, unknown>>(
  body: T,
  input: ProtectCheckAttachInput,
): Promise<T & { protect_terms?: ReturnType<typeof protectTermsJ1> }> {
  if (!protectTermsDisplayEnabled()) return body;
  // この欄は足し物。読めない・形が違う時は付けないだけで、判定の答えを落とさない。
  let matched: ProtectTermsMatch | null;
  try {
    matched = await matchProtectTermsForListing(input);
  } catch (error) {
    logServerErrorSafe("protect_terms.attach", error);
    return body;
  }
  if (!matched) return body;
  const withField = { ...body, protect_terms: protectTermsJ1(matched) };
  if (Buffer.byteLength(JSON.stringify(withField), "utf8") > CHECK_WITH_PROTECT_TERMS_MAX_BYTES) return body;
  return withField;
}

export function protectCheckAttachInputOf(
  check: Pick<
    CheckSellerOutput,
    "canonical_url" | "method" | "recommendation" | "not_in_catalog" | "pay_to_flags"
  > & { full_url_needed?: boolean },
  askedNetwork?: string | null,
): ProtectCheckAttachInput {
  return {
    canonicalUrl: check.canonical_url,
    method: check.method,
    recommendation: check.recommendation,
    notInCatalog: check.not_in_catalog,
    payToFlagsCount: check.pay_to_flags?.length ?? 0,
    fullUrlNeeded: check.full_url_needed === true,
    askedNetwork,
    nowMs: undefined,
  };
}