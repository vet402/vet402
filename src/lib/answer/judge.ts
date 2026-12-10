// ============================================================
// facts と buildDecision の出力 → ConsistentVerdict（D2 設計書 §3.2・2026-12-10）。
//
// judge は判定を書き換えない（I5: recommendation と reason_codes は buildDecision の出力そのまま）。足すのは
//   - 層（layers.ts の表から）
//   - 理由ごとの落ち方（cause）と、l0_fail の文（causes.ts）
//   - 判定と層が矛盾しないことの検査（assertConsistent）
// 検査に落ちたら: 試験（NODE_ENV が production でない）では例外で落とす。本番では log に出し、矛盾した層を
// unverified に落として返す（recommendation は変えない）。本番は止めずに記録する（observe）。
// ============================================================
import type { DecisionResult } from "@/lib/decision/decide";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { l0FailCauseOf, l0FailTextOf } from "./causes";
import { layersOf, layerStateOfReason } from "./layers";
import type { Cause, ConsistentVerdict, Layers, Reason } from "./types";

/** 答えの組み立ての版（判定の規則の版 rules_version とは別。規則は変えないので rules_version は上げない）。 */
export const ANSWER_VERSION = "2026-12-10.s4";

export class InconsistentVerdictError extends Error {
  constructor(
    readonly violations: string[],
    readonly detail: { recommendation: string; reason_codes: readonly string[]; layers: Layers },
  ) {
    super(`inconsistent verdict: ${violations.join(", ")}`);
    this.name = "InconsistentVerdictError";
  }
}

type ReasonLike = { code: string; effect: "sets_block" | "caps_at_warn" | "none" };

/**
 * I1 BLOCK ⇒ sets_block の理由が 1 つ以上あり、その理由の層がどれも fail。
 * I2 ALLOW ⇒ sets_block も caps_at_warn も無い。l0=pass、l1=pass（l1_waived_by_operator のときだけ別）、l2≠fail、terms≠fail。
 * I3 WARN ⇒ caps_at_warn の理由が 1 つ以上あり、sets_block は無い。
 * I4 fail の層には、その層で fail を置く理由が reasons に入っている（L0 は facts.l0.status=fail なら l0_fail）。
 * 破った規則の名前を返す（空なら矛盾なし）。
 */
export function consistencyViolations(
  decision: Pick<DecisionResult, "recommendation" | "reason_codes">,
  layers: Layers,
  reasons: readonly ReasonLike[],
): string[] {
  const out: string[] = [];
  const blockers = reasons.filter((r) => r.effect === "sets_block");
  const cappers = reasons.filter((r) => r.effect === "caps_at_warn");
  if (decision.recommendation === "BLOCK") {
    const ok = blockers.length > 0 && blockers.every((r) => {
      const hit = layerStateOfReason(r);
      return hit !== null && layers[hit.layer].state === "fail";
    });
    if (!ok) out.push("I1");
  }
  if (decision.recommendation === "ALLOW") {
    const waived = decision.reason_codes.includes("l1_waived_by_operator");
    const ok =
      blockers.length === 0 &&
      cappers.length === 0 &&
      layers.l0.state === "pass" &&
      (layers.l1.state === "pass" || waived) &&
      layers.l2.state !== "fail" &&
      layers.terms.state !== "fail";
    if (!ok) out.push("I2");
  }
  if (decision.recommendation === "WARN") {
    if (!(cappers.length > 0 && blockers.length === 0)) out.push("I3");
  }
  for (const name of ["l0", "l1", "l2", "terms"] as const) {
    if (layers[name].state !== "fail") continue;
    const backed = reasons.some((r) => {
      const hit = layerStateOfReason(r);
      return hit !== null && hit.layer === name && hit.state === "fail";
    });
    if (!backed) out.push(`I4_${name}`);
  }
  return out;
}

export type ConsistencyMode = "throw" | "observe";

function defaultMode(): ConsistencyMode {
  return process.env.NODE_ENV === "production" ? "observe" : "throw";
}

/** 検査。throw なら例外、observe なら log に出して、矛盾した層を unverified に落とした層を返す。 */
export function assertConsistent(
  decision: Pick<DecisionResult, "recommendation" | "reason_codes">,
  layers: Layers,
  reasons: readonly ReasonLike[],
  mode: ConsistencyMode = defaultMode(),
): Layers {
  const violations = consistencyViolations(decision, layers, reasons);
  if (violations.length === 0) return layers;
  const err = new InconsistentVerdictError(violations, {
    recommendation: decision.recommendation,
    reason_codes: decision.reason_codes,
    layers,
  });
  if (mode === "throw") throw err;
  logServerErrorSafe("answer_inconsistent_verdict", err);
  const degraded = { ...layers };
  for (const v of violations) {
    const name = v.startsWith("I4_") ? (v.slice(3) as keyof Layers) : null;
    if (name) degraded[name] = { ...degraded[name], state: "unverified" };
  }
  // I1〜I3 は層のどれが嘘かを決められない。判定を決めた理由の層が pass に見えないよう、pass の層を unverified に落とす。
  if (violations.some((v) => v === "I1" || v === "I2" || v === "I3")) {
    for (const name of ["l0", "l1", "l2", "terms"] as const) {
      if (degraded[name].state === "pass") degraded[name] = { ...degraded[name], state: "unverified" };
    }
  }
  return degraded;
}

/** 差し替え口（tests/parity-mutants.test.ts が変異を当てる）。本番は既定のまま。 */
export type JudgeDeps = {
  layersOf: typeof layersOf;
  l0FailTextOf: typeof l0FailTextOf;
};
export const DEFAULT_JUDGE_DEPS: JudgeDeps = { layersOf, l0FailTextOf };

/** 純関数（DB なし）。role=payer の答えだけを受ける。 */
export function judge(
  built: DecisionResult,
  opts: { mode?: ConsistencyMode; deps?: JudgeDeps } = {},
): ConsistentVerdict {
  if (built.role !== "payer") throw new Error("judge: role=payer only");
  const deps = opts.deps ?? DEFAULT_JUDGE_DEPS;
  const facts = built.facts as { l0: { status: string; fail_reason: string | null } };
  const l0Cause = l0FailCauseOf(facts.l0);
  const reasons: Reason[] = built.reasons.map((r) => {
    let cause: Cause | null = null;
    let text = r.text;
    if (r.code === "l0_fail" && l0Cause) {
      cause = l0Cause;
      text = deps.l0FailTextOf(l0Cause);
    }
    return { ...r, text, cause };
  });
  const raw = deps.layersOf(built.reasons, {
    l0Status: facts.l0.status,
    observedAt: { l0: built.freshness.l0, l1: built.freshness.l1, l2: built.freshness.l2 },
  });
  const layers = assertConsistent(built, raw, built.reasons, opts.mode);
  return {
    listing: {
      observatory_id: built.subject.observatory_id,
      canonical_url: built.subject.canonical_url,
      method: built.subject.method,
    },
    decision: built,
    reasons,
    layers,
    as_of: built.scoredAt,
    answer_version: ANSWER_VERSION,
  } as unknown as ConsistentVerdict;
}
