// presign / check の cache miss 用: DB 往復の conn・問い合わせ・app を AsyncLocalStorage で束ねる（値は ms と本数のみ）。

import { AsyncLocalStorage } from "node:async_hooks";
import { takeDbClientInitMs } from "@/lib/db/client";

export type DbMissTimingPhase = "resolve" | "decide" | "decide_registry" | "decide_refunds";

export type DbMissTimingSlice = {
  conn?: number;
  q?: number;
  qn?: number;
  app?: number;
  cold?: number;
  refundsSub?: RefundsSubTimingMs;
};

export type RefundsSubTimingMs = {
  through?: number;
  discover?: number;
  stats?: number;
  stats_purchases?: number;
  stats_failure_days?: number;
  stats_transfers?: number;
};

type Scope = {
  phase: DbMissTimingPhase;
  conn: number;
  q: number;
  qn: number;
  connInitTaken: boolean;
  refundsSub?: RefundsSubTimingMs;
};

const storage = new AsyncLocalStorage<Scope>();

let nowMs = (): number => performance.now();

/** Test hook: replace high-resolution clock (default `performance.now`). */
export function __setDbMissTimingNowForTests(replace: (() => number) | null): void {
  nowMs = replace ?? (() => performance.now());
}

export async function runDbMissTimingPhase<T>(
  phase: DbMissTimingPhase,
  fn: () => Promise<T>,
): Promise<{ value: T; slice: Pick<DbMissTimingSlice, "conn" | "q" | "qn" | "refundsSub"> }> {
  const scope: Scope = { phase, conn: 0, q: 0, qn: 0, connInitTaken: false };
  const value = await storage.run(scope, fn);
  return {
    value,
    slice: { conn: scope.conn, q: scope.q, qn: scope.qn, refundsSub: scope.refundsSub },
  };
}

/** decide_refunds フェーズ中だけ、返金読みの段タイミング用オブジェクトを返す。 */
export function refundsSubTimingSink(): RefundsSubTimingMs | undefined {
  const scope = storage.getStore();
  if (!scope || scope.phase !== "decide_refunds") return undefined;
  if (!scope.refundsSub) scope.refundsSub = {};
  return scope.refundsSub;
}

export function sliceWithApp(slice: Pick<DbMissTimingSlice, "conn" | "q" | "qn">, wallMs: number): DbMissTimingSlice {
  const conn = slice.conn ?? 0;
  const q = slice.q ?? 0;
  const qn = slice.qn ?? 0;
  return { conn, q, qn, app: Math.max(0, wallMs - conn - q) };
}

/** 1 回の db.execute（または同等）を計測する。スコープが無ければそのまま実行。 */
export async function timedDbExecute(fn: () => Promise<unknown>): Promise<unknown> {
  const scope = storage.getStore();
  if (!scope) return fn();
  if (!scope.connInitTaken) {
    scope.conn += takeDbClientInitMs();
    scope.connInitTaken = true;
  }
  const t0 = nowMs();
  try {
    return await fn();
  } finally {
    scope.q += nowMs() - t0;
    scope.qn += 1;
  }
}
