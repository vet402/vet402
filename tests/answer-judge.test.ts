// D2 S4（2026-12-10）: judge と assertConsistent（src/lib/answer/judge.ts）。
//   - BLOCK なのに層が全部 pass の組を judge に渡すと例外（試験＝CI では throw）
//   - buildDecision が出しうる答え（乱数 2 万通り・種は固定）で I1〜I4 が成り立ち、judge は recommendation と reason_codes を書き換えない（I5）
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertConsistent, consistencyViolations, InconsistentVerdictError, judge } from "@/lib/answer/judge";
import { layersOf } from "@/lib/answer/layers";
import { buildDecision, type DecisionResult, type DecisionSubject } from "@/lib/decision/decide";
import type { PayerOptions } from "@/lib/decision/rules";
import type { SellerFacts } from "@/lib/decision/types";

/** 基準時刻。事実の時刻はここからの相対だけ（固定日付と Date.now を混ぜない）。 */
const NOW = new Date();
const iso = (days: number | null) => (days === null ? null : new Date(NOW.getTime() - days * 86_400_000).toISOString());
const SUBJECT: DecisionSubject = { type: "resource", id: null, endpoint_id: "e", observatory_id: "00000000-0000-0000-0000-0000000000aa", canonical_url: "https://e.example/x", method: "GET" };

const FACTS: SellerFacts = {
  l0: { status: "pass", observed_at: iso(1), dialect: "v2", fail_reason: null },
  l1: { n_delivered: 1, n_settled: 1, n_attempts: 1, n_inconclusive: 0, n_probe_error: 0, p50_ms: null, p95_ms: null, last_purchase_id: null, observed_at: iso(1), last_attempt_at: iso(1) },
  l2: { status: "conform", declaration_hash: null, response_hash: null, diff_hash: null, missing_keys: null, observed_at: null },
  availability_7d: null,
  availability_30d: null,
  offer_stability: "stable",
  payees: [],
  settlement_30d_real: 0,
  settlement_30d_raw: 0,
  settlement_30d_test: 0,
  settlement_30d_measurement: 0,
  unique_payers_30d_real: 0,
  wash_dominated: false,
};

function build(facts: SellerFacts, options: PayerOptions): DecisionResult {
  return buildDecision({ role: "payer", subject: SUBJECT, facts, options, score: null, registry: { status: "off", tx_hash: null }, now: NOW });
}

test("BLOCK なのに層が全部 pass の組を judge に渡すと例外（CI）", () => {
  const ok = build(FACTS, { now: NOW, l1Timeline: { last_delivered_at: iso(2), last_signed_attempt_at: iso(2), latest_counted: { delivered: true }, n_paid_undelivered: 0, n_paid_undelivered_since_delivery: 0 } as never });
  assert.equal(ok.recommendation, "ALLOW");
  const forged = { ...ok, recommendation: "BLOCK" as const };
  assert.throws(() => judge(forged), (e: unknown) => e instanceof InconsistentVerdictError && e.violations.includes("I1"));
  // 直接の検査も同じ
  const allPass = layersOf(ok.reasons, { l0Status: "pass" });
  assert.throws(() => assertConsistent({ recommendation: "BLOCK", reason_codes: ok.reason_codes }, allPass, ok.reasons, "throw"));
});

test("本番（observe）では例外にせず、判定は変えずに pass の層を unverified に落とす", () => {
  const ok = build(FACTS, { now: NOW });
  const allPass = layersOf(ok.reasons, { l0Status: "pass" });
  const degraded = assertConsistent({ recommendation: "BLOCK", reason_codes: ok.reason_codes }, allPass, ok.reasons, "observe");
  assert.equal(degraded.l0.state, "unverified");
});

/** 種つきの乱数（mulberry32）。毎回同じ 2 万通り。 */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test("buildDecision が出しうる答えで I1〜I4 が成り立ち、judge は判定を書き換えない（I5）", () => {
  const rand = rng(20261210);
  const pick = <T,>(a: readonly T[]): T => a[Math.floor(rand() * a.length)];
  const recs: Record<string, number> = {};
  for (let i = 0; i < 20_000; i++) {
    const nAtt = pick([0, 0, 1, 2, 3, 5]);
    const nDel = Math.min(nAtt, pick([0, 0, 1, 2]));
    const f: SellerFacts = {
      ...FACTS,
      l0: { status: pick(["pass", "pass", "pass", "fail", "unverified"] as const), observed_at: iso(1), dialect: pick([null, "v1", "v2", "both"] as const), fail_reason: pick([null, "no_402", "price_mismatch"]) },
      l1: { ...FACTS.l1, n_delivered: nDel, n_settled: nAtt, n_attempts: nAtt, n_inconclusive: Math.min(nAtt, pick([0, 0, 1])) },
      l2: { ...FACTS.l2, status: pick(["conform", "mismatch", "undeclared", "not_checked"] as const), missing_keys: pick([null, ["a"]]) },
      offer_stability: pick(["stable", "drifting", "unknown"] as const),
      wash_dominated: rand() < 0.1,
    };
    // 売り手の側の数は「払ったのに届かない」の数を超えない（l1TimelineOf がそう作る）。
    const pud = pick([0, 0, 1, 2, 3]);
    const options = {
      now: NOW,
      allowWithoutL1: rand() < 0.3,
      operatorBlacklist: rand() < 0.05,
      callerDialect: pick([undefined, "v1", "v2"] as const),
      dataDepth: pick([undefined, "thin"] as const),
      paytoChange: pick([undefined, { unverified: true, declared: false }, { unverified: true, declared: true }]),
      l2ConformNoRequiredKeys: rand() < 0.2,
      l0UnverifiedCause: pick([undefined, "tls", "single_fail"]),
      l1NotCounted: pick([undefined, { total: 0, by: {} }, { total: 1, by: { held: 1 } }]),
      l1Timeline: {
        last_delivered_at: nDel > 0 ? iso(pick([1, 10, 40])) : pick([null, iso(50)]),
        last_signed_attempt_at: pick([null, iso(5), iso(40)]),
        latest_counted: pick([null, { delivered: true }, { delivered: false }]),
        n_paid_undelivered: pud,
        n_paid_undelivered_since_delivery: pud,
        n_paid_undelivered_seller_side_since_delivery: Math.min(pud, pick([0, 0, 1, 2])),
        n_settlement_unknown_since_delivery: pick([0, 0, 1]),
        n_paid_result_unseen_since_delivery: pick([0, 0, 1]),
      },
    } as unknown as PayerOptions;
    const built = build(f, options);
    recs[built.recommendation] = (recs[built.recommendation] ?? 0) + 1;
    const v = judge(built, { mode: "throw" });
    assert.equal(v.decision.recommendation, built.recommendation);
    assert.deepEqual(v.decision.reason_codes, built.reason_codes);
    assert.deepEqual(consistencyViolations(built, v.layers, built.reasons), []);
    if (built.reason_codes.includes("l0_fail")) {
      const r = v.reasons.find((x) => x.code === "l0_fail")!;
      assert.equal(r.cause?.code, f.l0.fail_reason ?? "unrecorded");
      // 公開の答え（buildDecision の reasons）と judge の文が同じ
      assert.equal(r.text, built.reasons.find((x) => x.code === "l0_fail")!.text);
    }
  }
  // 3 つの判定がどれも十分に出ている（乱数の偏りで検査が空にならない）
  for (const k of ["ALLOW", "WARN", "BLOCK"]) assert.ok((recs[k] ?? 0) >= 10, `${k}=${recs[k] ?? 0}`);
});
