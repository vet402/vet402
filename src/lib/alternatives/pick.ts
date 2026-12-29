// ============================================================
// VerdictAlternativesSubject、wantsVerdictAlternatives、verdictAlternativesOf、settledVerdictAlternativesOf を export する。
// 入口: VerdictAlternativesSubject、wantsVerdictAlternatives、verdictAlternativesOf、settledVerdictAlternativesOf。
// ============================================================
import type { Recommendation } from "@/lib/decision/rules";
import { ethereumWalletForManualList } from "@/lib/decision/manual-list-enforce";
import { normalizeResourceKey } from "@/lib/observatory/catalog-source";
import { sellerHostOfResourceKey } from "@/lib/sellers/host";
import { keysForListing } from "./match";
import type { AlternativeGate } from "./confirm";
import { rankVerdictAlternativeRows, toVerdictAlternative } from "./rank";
import { VERDICT_ALTERNATIVES_MAX, type VerdictAlternative, type VerdictAlternativesIndex, type VerdictAlternativesIndexRow } from "./types";

export type VerdictAlternativesSubject = {
  recommendation: Recommendation | null;
  observatoryId: string | null;
  resourceUrl: string;
  declaredSchema?: unknown;
  declarationHash?: string | null;
};

export type VerdictAlternativePick = {
  alternative: VerdictAlternative;
  payTo: string | null;
  /** 目録の条件を読む時の出品の id。答えには出さない。 */
  endpointId: string;
};

/** Only WARN and BLOCK carry alternatives. Callers skip the index read otherwise. */
export function wantsVerdictAlternatives(recommendation: Recommendation | null | undefined): boolean {
  return recommendation === "WARN" || recommendation === "BLOCK";
}

export function alternativeListKey(resourceUrl: string, network: string | null): string {
  return `${resourceUrl}\0${network ?? ""}`;
}

export function walletByAlternativeKey(picks: readonly VerdictAlternativePick[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const pick of picks) {
    const wallet = ethereumWalletForManualList(pick.payTo);
    if (!wallet) continue;
    out.set(alternativeListKey(pick.alternative.resourceUrl, pick.alternative.network), wallet);
  }
  return out;
}

function hostOf(url: string): string | null {
  try {
    return sellerHostOfResourceKey(normalizeResourceKey(url)) || null;
  } catch {
    return null;
  }
}

function subjectInput(subject: VerdictAlternativesSubject): PickVerdictAlternativesInput {
  return {
    recommendation: subject.recommendation,
    observatoryId: subject.observatoryId,
    resourceUrl: subject.resourceUrl,
    host: hostOf(subject.resourceUrl),
    match: keysForListing(subject.resourceUrl, subject.declaredSchema ?? null, subject.declarationHash),
  };
}

type PickVerdictAlternativesInput = import("./rank").PickVerdictAlternativesInput;

function picksFromRanked(
  ranked: VerdictAlternativesIndexRow[],
  gate?: AlternativeGate,
): VerdictAlternativePick[] {
  if (!gate) {
    return ranked.slice(0, VERDICT_ALTERNATIVES_MAX).map((row) => ({
      alternative: toVerdictAlternative(row),
      payTo: row.payTo ?? null,
      endpointId: row.endpointId,
    }));
  }

  const out: VerdictAlternativePick[] = [];
  const unconfirmed: VerdictAlternativesIndexRow[] = [];
  for (const row of ranked) {
    if (out.length >= VERDICT_ALTERNATIVES_MAX) break;
    if (gate.isConfirmed(row)) {
      out.push({ alternative: toVerdictAlternative(row), payTo: row.payTo ?? null, endpointId: row.endpointId });
    } else unconfirmed.push(row);
  }
  if (unconfirmed.length > 0) gate.request(unconfirmed);
  return out;
}

/**
 * Up to three alternatives with pay_to from the index row. With a gate, a row is returned only after the full
 * decision confirmed ALLOW for it. Unconfirmed rows are sent for confirmation and left out of this answer.
 */
export function verdictAlternativePicksOf(
  subject: VerdictAlternativesSubject,
  index: VerdictAlternativesIndex | null,
  gate?: AlternativeGate,
): VerdictAlternativePick[] {
  const ranked = rankVerdictAlternativeRows(subjectInput(subject), index);
  return picksFromRanked(ranked, gate);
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
  return verdictAlternativePicksOf(subject, index, gate).map((pick) => pick.alternative);
}

/**
 * Same as verdictAlternativePicksOf, but first decides the unconfirmed top candidates on the request
 * path for at most budgetMs (gate.settle). Used by check and decision so the first check of a
 * WARN/BLOCK listing already carries alternatives. Without settle it is verdictAlternativePicksOf.
 */
export async function settledVerdictAlternativePicksOf(
  subject: VerdictAlternativesSubject,
  index: VerdictAlternativesIndex | null,
  gate: AlternativeGate,
  budgetMs: number,
): Promise<VerdictAlternativePick[]> {
  if (!wantsVerdictAlternatives(subject.recommendation) || !index) return [];
  if (gate.settle) {
    const ranked = rankVerdictAlternativeRows(subjectInput(subject), index);
    let confirmed = 0;
    const unconfirmed: typeof ranked = [];
    for (const row of ranked) {
      if (confirmed >= VERDICT_ALTERNATIVES_MAX) break;
      if (gate.isConfirmed(row)) confirmed++;
      else unconfirmed.push(row);
    }
    if (confirmed < VERDICT_ALTERNATIVES_MAX && unconfirmed.length > 0) {
      try {
        await gate.settle(unconfirmed, budgetMs);
      } catch {
        // The answer goes out with what is confirmed.
      }
    }
  }
  return verdictAlternativePicksOf(subject, index, gate);
}

/**
 * Same as verdictAlternativesOf, but first decides the unconfirmed top candidates on the request
 * path for at most budgetMs (gate.settle). Used by check and decision so the first check of a
 * WARN/BLOCK listing already carries alternatives. Without settle it is verdictAlternativesOf.
 */
export async function settledVerdictAlternativesOf(
  subject: VerdictAlternativesSubject,
  index: VerdictAlternativesIndex | null,
  gate: AlternativeGate,
  budgetMs: number,
): Promise<VerdictAlternative[]> {
  const picks = await settledVerdictAlternativePicksOf(subject, index, gate, budgetMs);
  return picks.map((pick) => pick.alternative);
}