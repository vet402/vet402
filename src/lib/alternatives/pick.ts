import type { Recommendation } from "@/lib/decision/rules";
import { normalizeResourceKey } from "@/lib/observatory/catalog-source";
import { sellerHostOfResourceKey } from "@/lib/sellers/host";
import { keysForListing } from "./match";
import type { AlternativeGate } from "./confirm";
import { rankVerdictAlternativeRows, toVerdictAlternative } from "./rank";
import { VERDICT_ALTERNATIVES_MAX, type VerdictAlternative, type VerdictAlternativesIndex } from "./types";

export type VerdictAlternativesSubject = {
  recommendation: Recommendation | null;
  observatoryId: string | null;
  resourceUrl: string;
  declaredSchema?: unknown;
  declarationHash?: string | null;
};

/** Only WARN and BLOCK carry alternatives. Callers skip the index read otherwise. */
export function wantsVerdictAlternatives(recommendation: Recommendation | null | undefined): boolean {
  return recommendation === "WARN" || recommendation === "BLOCK";
}

function hostOf(url: string): string | null {
  try {
    return sellerHostOfResourceKey(normalizeResourceKey(url)) || null;
  } catch {
    return null;
  }
}

/**
 * Up to three alternatives. With a gate, a row is returned only after the full
 * decision confirmed ALLOW for it. Unconfirmed rows are sent for confirmation
 * and left out of this answer.
 */
export function verdictAlternativesOf(
  subject: VerdictAlternativesSubject,
  index: VerdictAlternativesIndex | null,
  gate?: AlternativeGate,
): VerdictAlternative[] {
  const ranked = rankVerdictAlternativeRows(
    {
      recommendation: subject.recommendation,
      observatoryId: subject.observatoryId,
      resourceUrl: subject.resourceUrl,
      host: hostOf(subject.resourceUrl),
      match: keysForListing(subject.resourceUrl, subject.declaredSchema ?? null, subject.declarationHash),
    },
    index,
  );
  if (!gate) return ranked.slice(0, VERDICT_ALTERNATIVES_MAX).map(toVerdictAlternative);

  const out: VerdictAlternative[] = [];
  const unconfirmed: typeof ranked = [];
  for (const row of ranked) {
    if (out.length >= VERDICT_ALTERNATIVES_MAX) break;
    if (gate.isConfirmed(row)) out.push(toVerdictAlternative(row));
    else unconfirmed.push(row);
  }
  if (unconfirmed.length > 0) gate.request(unconfirmed);
  return out;
}
