// ============================================================
// FIND_MIN_DELIVERED_RATE、FIND_MAX_ALTERNATIVES、FIND_POOL_SIZE、FIND_WINDOW_DAYS、sameListingUrl、findJudgedAttempts、wilsonLower、RankDropped、ほか 2 個 を export する。
// 入口: FIND_MIN_DELIVERED_RATE、FIND_MAX_ALTERNATIVES、FIND_POOL_SIZE、FIND_WINDOW_DAYS、sameListingUrl、findJudgedAttempts、wilsonLower、RankDropped、RankResult、rankFindAlternatives。
// ============================================================
import type { FindListing } from "@/lib/find/reads";
import { listingFit, type JobRoles } from "@/lib/find/fit";
import { pairAsked } from "@/lib/find/fx-pair";
import { namesSymbol } from "@/lib/find/price-symbols";
import { leftoverHits } from "@/lib/find/terms";

type FitListing = Pick<FindListing, "url" | "description" | "capabilityTags">;

/** 仕事の文の記号（NGN など）を、道か説明に持つ数。 */
const symbolHits = (listing: FitListing, symbols: readonly string[] | undefined): number => (symbols ?? []).filter((s) => namesSymbol(listing, s)).length;

/** 仕事への合い方だけの順（配達の記録は見ない）。同じなら 0。 */
export function compareListingsByJobFit(a: FitListing, b: FitListing, job: JobRoles): number {
  const fa = listingFit(a, job);
  const fb = listingFit(b, job);
  if (fb.score !== fa.score) return fb.score - fa.score;
  // 有料の find（pathOnly）は URL の組を読まない。
  const pair = job.pathOnly ? 0 : pairAsked(b.url, job.currencies) - pairAsked(a.url, job.currencies);
  if (pair !== 0) return pair;
  if (fa.exact !== fb.exact) return fa.exact ? -1 : 1;
  const symbols = symbolHits(b, job.symbols) - symbolHits(a, job.symbols);
  return symbols !== 0 ? symbols : leftoverHits(b, job.leftover) - leftoverHits(a, job.leftover);
}

export const FIND_MIN_DELIVERED_RATE = 0.8;
export const FIND_MAX_ALTERNATIVES = 3;
/** GET /api/v1/find?limit= と MCP find_x402_sellers の limit の上限。 */
export const FIND_LIMIT_MAX = 10;
export const FIND_POOL_SIZE = 25;
export const FIND_WINDOW_DAYS = 30;
/** 30 日に候補が 1 つも無い時だけ、無料の find が 1 回読む広い窓。 */
export const FIND_FALLBACK_WINDOW_DAYS = 90;
export const FIND_WINDOW_NOTE_90 =
  "No seller for this job could be listed from the last 30 days, so these rows come from paid tests 30 to 90 days ago. Call the URL once without paying and check it again before you pay.";

const WILSON_Z = 1.96;

export function sameListingUrl(a: string, b: string): boolean {
  const norm = (u: string): string | null => {
    try {
      const p = new URL(u);
      const host = p.host.toLowerCase();
      let path = p.pathname;
      if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
      return `${host}${path}`;
    } catch {
      return null;
    }
  };
  const na = norm(a);
  const nb = norm(b);
  return na !== null && na === nb;
}

/**
 * 足切りと順位の分母: 署名した試行 − 結果未確認（settled の 202 Accepted・HTTP なし・規則 2026-12-08.1）。
 * reads.ts の judged_30d と同じ。返す delivered_rate_pct もこれを分母にする（FIND_RATE_FORMULA v1.1-wilson95）。
 */
export function findJudgedAttempts(s: Pick<FindListing, "paidAttempts30d" | "resultUnseen30d">): number {
  return s.paidAttempts30d - Math.max(0, Math.min(s.paidAttempts30d, s.resultUnseen30d ?? 0));
}

export function wilsonLower(delivered: number, attempts: number): number {
  if (attempts <= 0) return 0;
  const p = delivered / attempts;
  const n = attempts;
  const z2 = WILSON_Z * WILSON_Z;
  const radicand = (p * (1 - p) + z2 / (4 * n)) / n;
  const num = p + z2 / (2 * n) - WILSON_Z * Math.sqrt(Math.max(0, radicand));
  const den = 1 + z2 / n;
  return num / den;
}

/** 下限が何を言うかの 1 文。数は上の関数で出す。 */
export const WILSON_MEANING = `The bound is low when tests are few: 1 of 1 delivered gives ${wilsonLower(1, 1).toFixed(2)}, and 10 of 10 gives ${wilsonLower(10, 10).toFixed(2)}.`;

export type ProtectFindRanking = {
  enabled: boolean;
  lowerBoundFor: (listing: FindListing) => number;
  protectSupportedFor?: (listing: FindListing) => boolean;
};

/** 同じ URL の掲載が同点の時に、先に選ぶ物の点（大きい方）。払う網の名指しがある時だけ渡す。 */
export type TiePreference = (row: FindListing) => number;

/** 同点は最後に掲載の id で決める。決めないと、DB が返した順で答えが変わる（2026-12-31）。 */
export function cmpListing(a: FindListing, b: FindListing, protect?: ProtectFindRanking, prefer?: TiePreference): number {
  if (protect?.enabled) {
    const pa = protect.lowerBoundFor(a);
    const pb = protect.lowerBoundFor(b);
    if (pb !== pa) return pb - pa;
    const sa = protect.protectSupportedFor?.(a) ? 1 : 0;
    const sb = protect.protectSupportedFor?.(b) ? 1 : 0;
    if (sb !== sa) return sb - sa;
  }
  const wa = wilsonLower(a.delivered30d, findJudgedAttempts(a));
  const wb = wilsonLower(b.delivered30d, findJudgedAttempts(b));
  if (wb !== wa) return wb - wa;
  const da = Number.isFinite(a.delivered30d) ? a.delivered30d : 0;
  const db = Number.isFinite(b.delivered30d) ? b.delivered30d : 0;
  if (db !== da) return db - da;
  const ta = a.lastAttemptAt ? Date.parse(a.lastAttemptAt) : 0;
  const tb = b.lastAttemptAt ? Date.parse(b.lastAttemptAt) : 0;
  const fa = Number.isFinite(ta) ? ta : 0;
  const fb = Number.isFinite(tb) ? tb : 0;
  if (fb !== fa) return fb - fa;
  const key = a.resourceKey.localeCompare(b.resourceKey);
  if (key !== 0) return key;
  const preferredRaw = prefer ? prefer(b) - prefer(a) : 0;
  const preferred = Number.isFinite(preferredRaw) ? preferredRaw : 0;
  if (preferred !== 0) return preferred;
  return a.observatoryId < b.observatoryId ? -1 : a.observatoryId > b.observatoryId ? 1 : 0;
}

export type RankDropped = { noPaidTest: number; lowRate: number; sameUrl: number };

export type RankResult = {
  alternatives: FindListing[];
  dropped: RankDropped;
};

export function rankFindAlternatives(
  pool: FindListing[],
  excludeUrl: string | null,
  maxAlternatives: number = FIND_MAX_ALTERNATIVES,
  job?: JobRoles | null,
  protectRanking?: ProtectFindRanking | null,
  prefer?: TiePreference,
): RankResult {
  const protect = protectRanking?.enabled ? protectRanking : undefined;
  const dropped: RankDropped = { noPaidTest: 0, lowRate: 0, sameUrl: 0 };
  const byResourceKey = new Map<string, FindListing>();
  for (const s of pool) {
    const key = s.resourceKey.toLowerCase();
    const prev = byResourceKey.get(key);
    if (!prev) {
      byResourceKey.set(key, s);
      continue;
    }
    if (cmpListing(s, prev, protect, prefer) < 0) {
      byResourceKey.set(key, s);
    }
  }
  const unique = [...byResourceKey.values()];

  const eligible: FindListing[] = [];
  for (const s of unique) {
    if (excludeUrl && sameListingUrl(s.url, excludeUrl)) {
      dropped.sameUrl++;
      continue;
    }
    if (s.paidAttempts30d < 1) {
      dropped.noPaidTest++;
      continue;
    }
    // 足切りの分母は paid − 結果未確認（202・HTTP なし・規則 2026-12-08.1・reads.ts の HAVING と同じ）。
    const judged = findJudgedAttempts(s);
    const rate = judged > 0 ? s.delivered30d / judged : 0;
    if (rate < FIND_MIN_DELIVERED_RATE) {
      dropped.lowRate++;
      continue;
    }
    eligible.push(s);
  }

  if (job) {
    // 仕事が渡されたら、両方またはその片方に合う掲載だけを返す。片方だけは無料にも有料にも残さない。
    if (job.actions.length === 0 && job.objects.length === 0 && !job.uses?.length && !job.phrase) return { alternatives: [], dropped };
    const kept = eligible
      .map((s) => ({ s, fit: listingFit(s, job) }))
      .filter((row) => row.fit.kind === "full")
      .sort((a, b) => {
        const fit = compareListingsByJobFit(a.s, b.s, job);
        if (fit !== 0) return fit;
        return cmpListing(a.s, b.s, protect, prefer);
      });
    return { alternatives: kept.slice(0, Math.min(maxAlternatives, kept.length)).map((row) => row.s), dropped };
  }

  eligible.sort((a, b) => cmpListing(a, b, protect, prefer));
  const cap = Math.max(1, Math.min(maxAlternatives, eligible.length));
  return {
    alternatives: eligible.slice(0, cap),
    dropped,
  };
}