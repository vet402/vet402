// ============================================================
// F19: an alternative is shown only after the full payer decision (the same
// decide() that GET /api/v1/check runs) said ALLOW for it in the last 5 min.
//
// The index is built from the delivery-feed window and a short L0 read, so its
// ALLOW can differ from the full facts (wash_dominated, offer drift, probes
// older than the window). This gate closes that gap. The request path only
// reads memory. Unconfirmed candidates are decided after the response, so a
// cold instance answers [] first and the real list afterwards.
// ============================================================
import { decide } from "@/lib/decision/decide";
import { runAfterResponse } from "@/lib/util/after-response";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import type { VerdictAlternativesIndexRow } from "./types";

export const ALTERNATIVE_CONFIRM_TTL_MS = 300_000;
/** Background decisions started per request at most. */
export const ALTERNATIVE_CONFIRM_PER_REQUEST = 6;
const MAX_ENTRIES = 2000;

export type AlternativeGate = {
  isConfirmed: (row: VerdictAlternativesIndexRow) => boolean;
  /** Ask for a decision on rows that are not confirmed yet (runs after the response). */
  request: (rows: VerdictAlternativesIndexRow[]) => void;
};

type ConfirmFn = (endpointId: string) => Promise<boolean>;

const verdicts = new Map<string, { at: number; allow: boolean }>();
const pending = new Set<string>();

async function confirmWithDecide(endpointId: string): Promise<boolean> {
  const d = await decide({ role: "payer", observatoryId: endpointId, operatorBlacklist: false, callerMaterial: null, skipScore: true });
  return d?.recommendation === "ALLOW";
}

let confirmFn: ConfirmFn = confirmWithDecide;

export function resetAlternativeConfirmForTest(fn: ConfirmFn | null = null): void {
  verdicts.clear();
  pending.clear();
  confirmFn = fn ?? confirmWithDecide;
}

function remember(endpointId: string, allow: boolean): void {
  verdicts.delete(endpointId);
  while (verdicts.size >= MAX_ENTRIES) {
    const oldest = verdicts.keys().next().value;
    if (oldest === undefined) break;
    verdicts.delete(oldest);
  }
  verdicts.set(endpointId, { at: Date.now(), allow });
}

function fresh(endpointId: string): { allow: boolean } | null {
  const v = verdicts.get(endpointId);
  if (!v || Date.now() - v.at >= ALTERNATIVE_CONFIRM_TTL_MS) return null;
  return v;
}

export const productionAlternativeGate: AlternativeGate = {
  isConfirmed: (row) => fresh(row.endpointId)?.allow === true,
  request: (rows) => {
    const todo = rows
      .filter((r) => fresh(r.endpointId) === null && !pending.has(r.endpointId))
      .slice(0, ALTERNATIVE_CONFIRM_PER_REQUEST);
    if (todo.length === 0) return;
    for (const r of todo) pending.add(r.endpointId);
    runAfterResponse(async () => {
      await Promise.all(
        todo.map(async (r) => {
          try {
            remember(r.endpointId, await confirmFn(r.endpointId));
          } catch (error) {
            logServerErrorSafe("alternatives.confirm", error);
          } finally {
            pending.delete(r.endpointId);
          }
        }),
      );
    });
  },
};
