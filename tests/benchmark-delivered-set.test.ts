// 2026-11-30 (TEN_OUT_OF_TEN A-X, decision (a)): the second known-good set's rule is fixed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DELIVERED_SET_RULE,
  deliveredSetCandidatesSql,
  deliveredSetEntryId,
  selectDeliveredSet,
} from "@/lib/benchmark/delivered-set";
import { payeeVerdictCause } from "@/lib/benchmark/delivered-runner";

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;

test("rule version 2 is the published rule (2026-12-08: result-not-seen rows out of judged settled)", () => {
  assert.deepEqual(DELIVERED_SET_RULE, {
    name: "l1_delivered",
    version: 2,
    windowDays: 30,
    minDelivered: 5,
    minDeliveredPctOfJudgedSettled: 90,
    maxEntries: 25,
    engine: "payee",
  });
  const doc = readFileSync("docs/ops/benchmark-delivered-set.md", "utf8");
  for (const s of ["Rule version 2", "did not see", "last 30 days", "at least 5", "at least 90%", "at most 25"]) {
    assert.ok(doc.includes(s), s);
  }
});

test("selectDeliveredSet applies every condition", () => {
  const picked = selectDeliveredSet([
    { payTo: addr(1), delivered: 5, judgedSettled: 5 }, // in: exactly at both lines
    { payTo: addr(2), delivered: 4, judgedSettled: 4 }, // out: too few
    { payTo: addr(3), delivered: 9, judgedSettled: 10 }, // in: 90%
    { payTo: addr(4), delivered: 8, judgedSettled: 9 }, // out: 88.9%
    { payTo: addr(5), delivered: 6, judgedSettled: 0 }, // out: no judged settled
    { payTo: "So1anaAddressNotEvm", delivered: 50, judgedSettled: 50 }, // out: not EVM
    { payTo: addr(6).toUpperCase().replace("0X", "0x"), delivered: 9, judgedSettled: 9 }, // in, lowercased
  ]);
  assert.deepEqual(
    picked.map((c) => c.payTo),
    [addr(3), addr(6), addr(1)],
  );
});

test("the set is capped at 25, by delivered desc then pay_to asc", () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ payTo: addr(i + 1), delivered: 10 + (i % 3), judgedSettled: 10 + (i % 3) }));
  const picked = selectDeliveredSet(many);
  assert.equal(picked.length, 25);
  for (let i = 1; i < picked.length; i++) {
    const a = picked[i - 1]!;
    const b = picked[i]!;
    assert.ok(a.delivered > b.delivered || (a.delivered === b.delivered && a.payTo < b.payTo));
  }
});

test("entries are carried as IDs, stable and case-insensitive", () => {
  const id = deliveredSetEntryId(addr(7));
  assert.match(id, /^l1d-[0-9a-f]{12}$/);
  assert.equal(deliveredSetEntryId(addr(7).toUpperCase()), id);
});

test("the SQL uses the shared delivery predicates and the same thresholds", () => {
  const q = deliveredSetCandidatesSql();
  const text = JSON.stringify(q);
  assert.ok(text.includes("http_status_paid"), "deliveredPredicate");
  assert.ok(text.includes("settled_4xx"), "held settled rows leave the denominator");
  assert.ok(text.includes("x402_l1_purchases"));
});

test("payee cause: degraded or partial reads are unmeasured, otherwise below the line", () => {
  assert.equal(payeeVerdictCause({ recommendation: "ALLOW", degraded: false, signalsUnavailable: [] }), null);
  assert.equal(payeeVerdictCause({ recommendation: "WARN", degraded: false, signalsUnavailable: ["native_drain"] }), "unmeasured_input");
  assert.equal(payeeVerdictCause({ recommendation: "WARN", degraded: false, signalsUnavailable: [] }), "below_allow_threshold");
});

test("rows of the second set keep the exclusions of the first set", () => {
  const src = readFileSync("src/lib/benchmark/delivered-runner.ts", "utf8");
  assert.match(src, /source: OPERATOR_BENCHMARK_SOURCE/);
  assert.match(src, /kind: BENCHMARK_SEED_KIND/);
  assert.match(src, /benchmarkSet: DELIVERED_SET_NAME/);
  const vercel = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons: { path: string }[] };
  assert.ok(vercel.crons.some((c) => c.path === "/api/cron/benchmark-delivered-scan"));
});

test("the second set's report: own causes, allow rate from minSample, caveat always present", async () => {
  const { computeDeliveredBenchmarkReport, classifyVerdictCause } = await import("@/lib/scoring/benchmark-report");
  assert.equal(classifyVerdictCause({ benchmark: { set: "l1_delivered", cause: "unmeasured_input" } }), "unmeasured_input");
  assert.equal(classifyVerdictCause({ benchmark: { set: "l1_delivered", cause: null } }), "signals_missing");
  const rows = [
    ...Array.from({ length: 8 }, (_, i) => ({ relatedWallet: addr(100 + i), recommendation: "ALLOW", outcomeType: "confirmed_legitimate", detectedAt: "2026-11-30T00:00:00Z" })),
    ...Array.from({ length: 2 }, (_, i) => ({
      relatedWallet: addr(200 + i),
      recommendation: "WARN",
      outcomeType: "confirmed_legitimate",
      detectedAt: "2026-11-30T00:00:00Z",
      signals: { benchmark: { set: "l1_delivered", cause: "below_allow_threshold" } },
    })),
  ];
  const r = computeDeliveredBenchmarkReport(rows, Date.parse("2026-11-30T12:00:00Z"));
  assert.equal(r.knownGood.total, 10);
  assert.equal(r.knownGood.allowRate, 80);
  assert.equal(r.knownGood.notAllowedCauses.below_allow_threshold, 2);
  // 2026-12-08.1: judged_settled から結果を見届けていない行を引くので規則の版は 2（delivered-set.ts）。
  assert.equal(r.rule.version, 2);
  assert.ok(r.caveat.length > 0);
  assert.equal(computeDeliveredBenchmarkReport([]).knownGood.allowRate, null);
});
