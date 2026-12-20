import { wilsonLower } from "@/lib/find/rank";
import {
  type AffiliatedListsState,
  isAffiliatedForProtect,
  isStaticallyAffiliatedForProtect,
} from "@/lib/protect/affiliated-lists";
import { protectBlendWpMax, protectRankingBlendEnabled } from "@/lib/protect/config";
import { isProtectAggregateChain } from "@/lib/protect/mainnet-chain";
import { normalizedUnitKey } from "@/lib/protect/outcome-report";

export type ProtectEvidenceStatus = "qualified" | "insufficient_independence" | "no_data";

export type CountBucket = "0" | "1-2" | "3-9" | "10+";

export type FailBreakdown = {
  equivocation: number;
  body_reveal: number;
  zktls_mismatch: number;
  undecryptable: number;
  declaration_mismatch: number;
  other: number;
};

export type ProtectOutcomeRow = {
  idempotencyKey: string;
  paymentInfoHash: string;
  itemIndex: number | null;
  lane: string;
  amount: string;
  verdict: "pass" | "fail";
  reasonCodes: string[];
  captureTxHash: string | null;
  voidTxHash: string | null;
  decidedAt: string;
  affiliated: boolean;
  origin: string;
  receiver: string;
  chain: string;
};

export type ProtectEligibleSummary = {
  resolved_30d: number;
  distinct_payers_30d: number;
  max_payer_share_30d: number;
  pass_30d: number;
  fail_30d: number;
  failCodes: string[];
  last_decided_at: string | null;
  qualified: boolean;
  status: ProtectEvidenceStatus;
  count_bucket: CountBucket;
};

export type PayerResolution = {
  payerKey: string | null;
  unresolved: boolean;
  amountAtomic: bigint;
};

export type ProtectEvidenceInput = {
  rows: readonly ProtectOutcomeRow[];
  payerByUnitKey: ReadonlyMap<string, PayerResolution>;
  observedAt: Date;
  vet402WilsonLb?: number;
  vet402Settled30d?: number;
  buyerPoolAddresses?: ReadonlySet<string>;
  affiliatedLists: AffiliatedListsState;
};

export type ProtectEvidence = {
  status: ProtectEvidenceStatus;
  count_bucket: CountBucket | null;
  resolved_30d: number | null;
  distinct_payers_30d: number | null;
  pass_30d: number | null;
  fail_30d: number | null;
  pass_rate_30d: number | null;
  wilson_lower_bound: number | null;
  fail_breakdown: FailBreakdown | null;
  blend_weight: number;
  blend_applied: boolean;
  last_decided_at: string | null;
  protect_adjusted_lower_bound: number | null;
  w_p: number;
};

export function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}

export function wilsonLbPass(k: number, n: number): number {
  if (n <= 0) return 0;
  return round6(wilsonLower(k, n));
}

function countBucket(resolved: number): CountBucket {
  if (resolved <= 0) return "0";
  if (resolved <= 2) return "1-2";
  if (resolved <= 9) return "3-9";
  return "10+";
}

function mapFailBreakdown(codes: string[]): FailBreakdown {
  const b: FailBreakdown = {
    equivocation: 0,
    body_reveal: 0,
    zktls_mismatch: 0,
    undecryptable: 0,
    declaration_mismatch: 0,
    other: 0,
  };
  for (const c of codes) {
    if (c === "seller_equivocation") b.equivocation += 1;
    else if (c === "undecryptable_body") b.undecryptable += 1;
    else if (c.startsWith("rule_violation:")) b.declaration_mismatch += 1;
    else if (c === "delivered_hash_mismatch") b.body_reveal += 1;
    else if (c === "pass_zktls") b.zktls_mismatch += 1;
    else if (c === "declaration_mismatch") b.declaration_mismatch += 1;
    else b.other += 1;
  }
  return b;
}

/** Item reports win over batch rows for the same paymentInfoHash (spec 3.1(a)). */
export function selectDeduplicatedRows(
  rows: readonly ProtectOutcomeRow[],
  extraExclude?: (row: ProtectOutcomeRow) => boolean,
): ProtectOutcomeRow[] {
  const byHash = new Map<string, ProtectOutcomeRow[]>();
  for (const r of rows) {
    if (r.lane === "anvil" || r.affiliated || !isProtectAggregateChain(r.chain)) continue;
    if (extraExclude?.(r)) continue;
    const h = r.paymentInfoHash.toLowerCase();
    const list = byHash.get(h) ?? [];
    list.push(r);
    byHash.set(h, list);
  }
  const out: ProtectOutcomeRow[] = [];
  for (const list of byHash.values()) {
    const items = list.filter((r) => r.itemIndex !== null);
    if (items.length > 0) out.push(...items);
    else if (list.some((r) => r.itemIndex === null)) {
      const batch = list.find((r) => r.itemIndex === null);
      if (batch) out.push(batch);
    }
  }
  const seen = new Set<string>();
  const deduped: ProtectOutcomeRow[] = [];
  for (const r of out) {
    const key = normalizedUnitKey(r.paymentInfoHash, r.itemIndex);
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(r);
  }
  return deduped;
}

function effectiveMaxPayerShare(
  payerUsd: Map<string, bigint>,
  unresolvedUsd: bigint,
  totalUsd: bigint,
): number {
  if (totalUsd <= 0n) return 1;
  let maxKnown = 0n;
  for (const v of payerUsd.values()) if (v > maxKnown) maxKnown = v;
  const num = maxKnown + unresolvedUsd;
  return Number(num) / Number(totalUsd);
}

function affiliatedExclude(
  input: ProtectEvidenceInput,
): ((row: ProtectOutcomeRow) => boolean) | undefined {
  const lists = input.affiliatedLists;
  if (lists == null || !lists.ok) {
    return (row) => {
      const unitKey = normalizedUnitKey(row.paymentInfoHash, row.itemIndex);
      const payer = input.payerByUnitKey.get(unitKey);
      return isStaticallyAffiliatedForProtect(row.receiver, payer?.payerKey ?? null, row.chain);
    };
  }
  return (row) => {
    const unitKey = normalizedUnitKey(row.paymentInfoHash, row.itemIndex);
    const payer = input.payerByUnitKey.get(unitKey);
    return isAffiliatedForProtect(
      row.receiver,
      payer?.payerKey ?? null,
      row.paymentInfoHash,
      lists,
    );
  };
}

function bucketForAffiliatedListsUnavailable(input: ProtectEvidenceInput): CountBucket {
  const observedMs = input.observedAt.getTime();
  const staticExclude = (row: ProtectOutcomeRow) => {
    const unitKey = normalizedUnitKey(row.paymentInfoHash, row.itemIndex);
    const payer = input.payerByUnitKey.get(unitKey);
    return isStaticallyAffiliatedForProtect(row.receiver, payer?.payerKey ?? null, row.chain);
  };
  const eligible = selectDeduplicatedRows(input.rows, staticExclude).filter((r) => {
    const decided = Date.parse(r.decidedAt);
    if (!Number.isFinite(decided) || decided > observedMs) return false;
    return observedMs - decided >= 0 && observedMs - decided <= WINDOW_MS;
  });
  return countBucket(eligible.length);
}

function insufficientAffiliatedMask(count_bucket: CountBucket): ProtectEvidence {
  return {
    status: "insufficient_independence",
    count_bucket,
    resolved_30d: null,
    distinct_payers_30d: null,
    pass_30d: null,
    fail_30d: null,
    pass_rate_30d: null,
    wilson_lower_bound: null,
    fail_breakdown: null,
    blend_weight: 0,
    blend_applied: false,
    last_decided_at: null,
    protect_adjusted_lower_bound: null,
    w_p: 0,
  };
}

function affiliatedListsUnavailable(input: ProtectEvidenceInput): boolean {
  const lists = input.affiliatedLists;
  return lists == null || !lists.ok;
}

const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

function eligibleRowsForWindow(input: ProtectEvidenceInput, observedMs: number): ProtectOutcomeRow[] {
  return selectDeduplicatedRows(input.rows, affiliatedExclude(input)).filter((r) => {
    const decided = Date.parse(r.decidedAt);
    if (!Number.isFinite(decided) || decided > observedMs) return false;
    return observedMs - decided >= 0 && observedMs - decided <= WINDOW_MS;
  });
}

/** Unmasked counts for blend anomaly (spec 3.1(e)). */
export function summarizeProtectEligible(
  input: ProtectEvidenceInput,
  observedAt: Date = input.observedAt,
): ProtectEligibleSummary | null {
  if (affiliatedListsUnavailable(input)) return null;
  const observedMs = observedAt.getTime();
  const eligible = eligibleRowsForWindow(input, observedMs);
  const resolved_30d = eligible.length;
  const count_bucket = countBucket(resolved_30d);
  let last_decided_at: string | null = null;
  for (const r of eligible) {
    if (!last_decided_at || r.decidedAt > last_decided_at) last_decided_at = r.decidedAt;
  }

  const payerUsd = new Map<string, bigint>();
  let unresolvedUsd = 0n;
  let totalUsd = 0n;
  let pass_30d = 0;
  let fail_30d = 0;
  const failCodes: string[] = [];

  for (const r of eligible) {
    let amount: bigint;
    try {
      amount = BigInt(r.amount);
    } catch {
      continue;
    }
    totalUsd += amount;
    if (r.verdict === "pass") pass_30d += 1;
    else {
      fail_30d += 1;
      failCodes.push(...r.reasonCodes);
    }
    const unitKey = normalizedUnitKey(r.paymentInfoHash, r.itemIndex);
    const payer = input.payerByUnitKey.get(unitKey);
    if (!payer || payer.unresolved || !payer.payerKey) {
      unresolvedUsd += amount;
      continue;
    }
    payerUsd.set(payer.payerKey, (payerUsd.get(payer.payerKey) ?? 0n) + amount);
  }

  const distinct_payers_30d = payerUsd.size;
  const max_payer_share_30d = effectiveMaxPayerShare(payerUsd, unresolvedUsd, totalUsd);
  const qualified =
    resolved_30d >= 1 && distinct_payers_30d >= 3 && max_payer_share_30d <= 0.5 + 1e-12;

  let status: ProtectEvidenceStatus = "no_data";
  if (resolved_30d >= 1 && !qualified) status = "insufficient_independence";
  if (qualified) status = "qualified";

  return {
    resolved_30d,
    distinct_payers_30d,
    max_payer_share_30d,
    pass_30d,
    fail_30d,
    failCodes,
    last_decided_at,
    qualified,
    status,
    count_bucket,
  };
}

export function aggregateProtectEvidence(input: ProtectEvidenceInput): ProtectEvidence {
  if (affiliatedListsUnavailable(input)) {
    return insufficientAffiliatedMask(bucketForAffiliatedListsUnavailable(input));
  }

  const summary = summarizeProtectEligible(input);
  if (!summary) return insufficientAffiliatedMask(bucketForAffiliatedListsUnavailable(input));

  const {
    resolved_30d,
    distinct_payers_30d,
    count_bucket,
    last_decided_at,
    pass_30d,
    fail_30d,
    failCodes,
    status,
  } = summary;

  const n = pass_30d + fail_30d;
  const pass_rate_30d = n > 0 ? round6(pass_30d / n) : 0;
  const wilson_lower_bound = wilsonLbPass(pass_30d, n);

  const masked = status !== "qualified";
  const vet402Wilson = input.vet402WilsonLb ?? 0;
  const vet402Settled = input.vet402Settled30d ?? 0;
  const blendOn = protectRankingBlendEnabled();

  let w_p = 0;
  let protect_adjusted_lower_bound: number | null = null;
  let blend_applied = false;

  if (blendOn && status === "qualified") {
    w_p = round6(Math.min(protectBlendWpMax(), resolved_30d / (resolved_30d + 50)));
    if (vet402Settled > 0) {
      protect_adjusted_lower_bound = round6((1 - w_p) * vet402Wilson + w_p * wilson_lower_bound);
    } else {
      protect_adjusted_lower_bound = round6(wilson_lower_bound * (resolved_30d / (resolved_30d + 10)));
    }
    blend_applied = true;
  } else {
    protect_adjusted_lower_bound = round6(vet402Wilson);
  }

  const fail_breakdown = mapFailBreakdown(failCodes);

  return {
    status,
    count_bucket,
    resolved_30d: masked ? null : resolved_30d,
    distinct_payers_30d: masked ? null : distinct_payers_30d,
    pass_30d: masked ? null : pass_30d,
    fail_30d: masked ? null : fail_30d,
    pass_rate_30d: masked ? null : pass_rate_30d,
    wilson_lower_bound: masked ? null : wilson_lower_bound,
    fail_breakdown: masked ? null : fail_breakdown,
    blend_weight: w_p,
    blend_applied,
    last_decided_at: masked ? null : last_decided_at,
    protect_adjusted_lower_bound: masked ? null : protect_adjusted_lower_bound,
    w_p,
  };
}