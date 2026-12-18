import type { ProtectOutcomeRow } from "@/lib/protect/evidence";
import { selectDeduplicatedRows } from "@/lib/protect/evidence";
import { isProtectAggregateChain } from "@/lib/protect/mainnet-chain";
import { normalizedUnitKey } from "@/lib/protect/outcome-report";

const FIVE_FAIL_MS = 24 * 60 * 60 * 1000;

export type ConsecutiveFailInput = {
  rows: readonly ProtectOutcomeRow[];
  payerByUnitKey: ReadonlyMap<string, { payerKey: string | null; unresolved: boolean }>;
  observedAt: Date;
  extraExclude?: (row: ProtectOutcomeRow) => boolean;
};

/** Spec 3.1(d): last 5 normalized units all fail, oldest within 24h, with A9 payers on those 5. */
export function protectConsecutiveFailBlock(input: ConsecutiveFailInput): boolean {
  const eligible = selectDeduplicatedRows(input.rows, (row) => {
    if (!isProtectAggregateChain(row.chain)) return true;
    if (input.extraExclude?.(row)) return true;
    return false;
  });
  const observedMs = input.observedAt.getTime();
  const sorted = [...eligible].sort((a, b) => {
    const da = Date.parse(a.decidedAt);
    const db = Date.parse(b.decidedAt);
    if (db !== da) return db - da;
    return a.paymentInfoHash.localeCompare(b.paymentInfoHash);
  });
  const last5 = sorted.slice(0, 5);
  if (last5.length < 5) return false;
  if (last5.some((r) => r.verdict !== "fail")) return false;
  const oldest = Date.parse(last5[4]!.decidedAt);
  if (!Number.isFinite(oldest) || observedMs - oldest > FIVE_FAIL_MS) return false;

  const payerUsd = new Map<string, bigint>();
  let totalUsd = 0n;
  for (const r of last5) {
    let amount = 0n;
    try {
      amount = BigInt(r.amount);
    } catch {
      return false;
    }
    totalUsd += amount;
    const unitKey = normalizedUnitKey(r.paymentInfoHash, r.itemIndex);
    const payer = input.payerByUnitKey.get(unitKey);
    if (!payer || payer.unresolved || !payer.payerKey) return false;
    payerUsd.set(payer.payerKey, (payerUsd.get(payer.payerKey) ?? 0n) + amount);
  }
  if (totalUsd <= 0n) return false;
  const distinct = payerUsd.size;
  let maxKnown = 0n;
  for (const v of payerUsd.values()) if (v > maxKnown) maxKnown = v;
  const share = Number(maxKnown) / Number(totalUsd);
  return distinct >= 3 && share <= 0.5 + 1e-12;
}