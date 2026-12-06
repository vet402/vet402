// ============================================================
// F19: an alternative is shown only after the full payer decision (the same
// decide() that GET /api/v1/check runs) said ALLOW for it in the last 5 min.
//
// The index is built from the delivery-feed window and a short L0 read, so its
// ALLOW can differ from the full facts (wash_dominated, offer drift, probes
// older than the window). This gate closes that gap.
//
// 2026-12-07: deciding only after the response meant the first check of a
// listing always answered [] (the gate is per instance, 5 min), and safePay
// checks once before it pays. settle() now decides the unconfirmed candidates
// on the request path for a short budget; what does not finish in time keeps
// running and is used by the next check.
// ============================================================
import { decide } from "@/lib/decision/decide";
import { keepAliveUntilSettled, runAfterResponse } from "@/lib/util/after-response";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import type { VerdictAlternativesIndexRow } from "./types";

export const ALTERNATIVE_CONFIRM_TTL_MS = 300_000;
/** Background decisions started per request at most. */
export const ALTERNATIVE_CONFIRM_PER_REQUEST = 6;
/** Longest a check waits for the candidates' decisions (WARN/BLOCK only, once per 60 s check cache). */
export const ALTERNATIVE_CONFIRM_BUDGET_MS = 1500;
const MAX_ENTRIES = 2000;

export type AlternativeGate = {
  isConfirmed: (row: VerdictAlternativesIndexRow) => boolean;
  /** Ask for a decision on rows that are not confirmed yet (runs after the response). */
  request: (rows: VerdictAlternativesIndexRow[]) => void;
  /** Decide rows that are not confirmed yet now, and wait for them at most budgetMs. */
  settle?: (rows: VerdictAlternativesIndexRow[], budgetMs: number) => Promise<void>;
};

type ConfirmFn = (endpointId: string) => Promise<boolean>;

const verdicts = new Map<string, { at: number; allow: boolean }>();
const pending = new Map<string, Promise<void>>();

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

function decideOne(endpointId: string): Promise<void> {
  const running = pending.get(endpointId);
  if (running) return running;
  const p = (async () => {
    try {
      remember(endpointId, await confirmFn(endpointId));
    } catch (error) {
      logServerErrorSafe("alternatives.confirm", error);
    } finally {
      pending.delete(endpointId);
    }
  })();
  pending.set(endpointId, p);
  return p;
}

function todoOf(rows: VerdictAlternativesIndexRow[]): VerdictAlternativesIndexRow[] {
  return rows.filter((r) => fresh(r.endpointId) === null).slice(0, ALTERNATIVE_CONFIRM_PER_REQUEST);
}

export const productionAlternativeGate: AlternativeGate = {
  isConfirmed: (row) => fresh(row.endpointId)?.allow === true,
  request: (rows) => {
    const todo = todoOf(rows).filter((r) => !pending.has(r.endpointId));
    if (todo.length === 0) return;
    runAfterResponse(async () => {
      await Promise.all(todo.map((r) => decideOne(r.endpointId)));
    });
  },
  settle: async (rows, budgetMs) => {
    const todo = todoOf(rows);
    if (todo.length === 0) return;
    const all = Promise.all(todo.map((r) => decideOne(r.endpointId)));
    keepAliveUntilSettled(all);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.max(0, budgetMs));
    });
    try {
      await Promise.race([all.then(() => undefined), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  },
};
