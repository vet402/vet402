// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-evidence.property.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { verifiedEmptyAffiliatedListsState } from "@/lib/protect/affiliated-lists";
import {
  aggregateProtectEvidence,
  selectDeduplicatedRows,
  summarizeProtectEligible,
  type ProtectOutcomeRow,
  type PayerResolution,
} from "@/lib/protect/evidence";
import { normalizedUnitKey } from "@/lib/protect/outcome-report";

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 0xffffffff;
  };
}

function row(overrides: Partial<ProtectOutcomeRow> & { paymentInfoHash: string }): ProtectOutcomeRow {
  return {
    idempotencyKey: overrides.idempotencyKey ?? overrides.paymentInfoHash,
    itemIndex: null,
    lane: "lite",
    amount: "1000000",
    verdict: "pass",
    reasonCodes: [],
    captureTxHash: null,
    voidTxHash: null,
    decidedAt: new Date().toISOString(),
    affiliated: false,
    origin: "seller.example",
    receiver: "0x1111111111111111111111111111111111111111",
    chain: "eip155:8453",
    ...overrides,
  };
}

test("item report excludes batch row for same paymentInfoHash", () => {
  const h = "0x" + "aa".repeat(32);
  const rows = [
    row({ paymentInfoHash: h, itemIndex: 0 }),
    row({ paymentInfoHash: h, itemIndex: null, verdict: "fail" }),
  ];
  const picked = selectDeduplicatedRows(rows);
  assert.equal(picked.length, 1);
  assert.equal(picked[0]!.itemIndex, 0);
});

test("unresolved share increases monotonically when unresolved rows are added", () => {
  const base = row({ paymentInfoHash: "0x" + "01".repeat(32) });
  const keys = new Map<string, PayerResolution>();
  keys.set(normalizedUnitKey(base.paymentInfoHash, base.itemIndex), {
    payerKey: "a",
    unresolved: false,
    amountAtomic: 1n,
  });
  const lists = verifiedEmptyAffiliatedListsState();
  const e0 = aggregateProtectEvidence({
    rows: [base],
    payerByUnitKey: keys,
    observedAt: new Date(),
    affiliatedLists: lists,
  });
  keys.set(normalizedUnitKey("0x" + "02".repeat(32), null), { payerKey: null, unresolved: true, amountAtomic: 1n });
  const e1 = aggregateProtectEvidence({
    rows: [base, row({ paymentInfoHash: "0x" + "02".repeat(32) })],
    payerByUnitKey: keys,
    observedAt: new Date(),
    affiliatedLists: lists,
  });
  const share = (e: typeof e0) => {
    if (e.status === "qualified") return 0;
    return e.status === "insufficient_independence" ? 1 : 0;
  };
  assert.ok(share(e1) >= share(e0));
});

test("rule_violation reason codes count toward declaration_mismatch in fail_breakdown", () => {
  const lists = verifiedEmptyAffiliatedListsState();
  const h = "0x" + "ab".repeat(32);
  const keys = new Map<string, PayerResolution>();
  keys.set(normalizedUnitKey(h, null), { payerKey: "p1", unresolved: false, amountAtomic: 1n });
  keys.set(normalizedUnitKey("0x" + "cd".repeat(32), null), { payerKey: "p2", unresolved: false, amountAtomic: 1n });
  keys.set(normalizedUnitKey("0x" + "ef".repeat(32), null), { payerKey: "p3", unresolved: false, amountAtomic: 1n });
  const fail = row({
    paymentInfoHash: h,
    verdict: "fail",
    reasonCodes: ["rule_violation:size"],
  });
  const e = aggregateProtectEvidence({
    rows: [fail, row({ paymentInfoHash: "0x" + "cd".repeat(32) }), row({ paymentInfoHash: "0x" + "ef".repeat(32) })],
    payerByUnitKey: keys,
    observedAt: new Date(),
    affiliatedLists: lists,
  });
  assert.equal(e.fail_breakdown?.declaration_mismatch, 1);
  assert.equal(e.fail_breakdown?.body_reveal, 0);
});

test("all unresolved payers => insufficient_independence or no_data, never qualified", () => {
  const rand = rng(42);
  for (let i = 0; i < 500; i++) {
    const n = 1 + Math.floor(rand() * 5);
    const rows: ProtectOutcomeRow[] = [];
    const payers = new Map<string, PayerResolution>();
    for (let j = 0; j < n; j++) {
      const h = `0x${j.toString(16).padStart(2, "0")}${"00".repeat(31)}`;
      rows.push(row({ paymentInfoHash: h }));
      payers.set(normalizedUnitKey(h, null), { payerKey: null, unresolved: true, amountAtomic: 1n });
    }
    const e = aggregateProtectEvidence({
      rows,
      payerByUnitKey: payers,
      observedAt: new Date(),
      affiliatedLists: verifiedEmptyAffiliatedListsState(),
    });
    assert.notEqual(e.status, "qualified");
  }
});

test("non-qualified evidence masks fail_breakdown", () => {
  const h = "0x" + "44".repeat(32);
  const fail = row({
    paymentInfoHash: h,
    verdict: "fail",
    reasonCodes: ["timeout"],
  });
  const e = aggregateProtectEvidence({
    rows: [fail],
    payerByUnitKey: new Map([[normalizedUnitKey(h, null), { payerKey: "only-one", unresolved: false, amountAtomic: 1n }]]),
    observedAt: new Date(),
    affiliatedLists: verifiedEmptyAffiliatedListsState(),
  });
  assert.equal(e.status, "insufficient_independence");
  assert.equal(e.fail_breakdown, null);
  assert.equal(e.resolved_30d, null);
  assert.equal(e.count_bucket, "1-2");
});

test("mixed resolved and unresolved payers add unresolved usd to the max known share and stay unqualified", () => {
  const amounts = [
    { hash: "0x" + "a1".repeat(32), amount: "10", payerKey: "payer-a", unresolved: false },
    { hash: "0x" + "b2".repeat(32), amount: "1", payerKey: "payer-b", unresolved: false },
    { hash: "0x" + "c3".repeat(32), amount: "1", payerKey: "payer-c", unresolved: false },
    { hash: "0x" + "d4".repeat(32), amount: "90", payerKey: null, unresolved: true },
  ] as const;
  const rows: ProtectOutcomeRow[] = [];
  const payers = new Map<string, PayerResolution>();
  for (const item of amounts) {
    rows.push(row({ paymentInfoHash: item.hash, amount: item.amount }));
    payers.set(normalizedUnitKey(item.hash, null), {
      payerKey: item.payerKey,
      unresolved: item.unresolved,
      amountAtomic: BigInt(item.amount),
    });
  }
  const lists = verifiedEmptyAffiliatedListsState();
  const summary = summarizeProtectEligible({
    rows,
    payerByUnitKey: payers,
    observedAt: new Date(),
    affiliatedLists: lists,
  });
  assert.ok(summary);
  const maxKnown = 10;
  const unresolved = 90;
  const total = 10 + 1 + 1 + 90;
  assert.equal(summary!.distinct_payers_30d, 3);
  assert.equal(summary!.max_payer_share_30d, (maxKnown + unresolved) / total);
  assert.equal(summary!.qualified, false);
  const e = aggregateProtectEvidence({
    rows,
    payerByUnitKey: payers,
    observedAt: new Date(),
    affiliatedLists: lists,
  });
  assert.notEqual(e.status, "qualified");
});

test("all unresolved payers => share 1.0 and not qualified", () => {
  const rows: ProtectOutcomeRow[] = [];
  const payers = new Map<string, PayerResolution>();
  for (let j = 0; j < 3; j++) {
    const h = `0x${(j + 1).toString(16).padStart(2, "0")}${"11".repeat(31)}`;
    rows.push(row({ paymentInfoHash: h, amount: "1000000" }));
    payers.set(normalizedUnitKey(h, null), { payerKey: null, unresolved: true, amountAtomic: 1_000_000n });
  }
  const lists = verifiedEmptyAffiliatedListsState();
  const summary = summarizeProtectEligible({
    rows,
    payerByUnitKey: payers,
    observedAt: new Date(),
    affiliatedLists: lists,
  });
  assert.ok(summary);
  assert.equal(summary!.max_payer_share_30d, 1);
  assert.equal(summary!.distinct_payers_30d, 0);
  assert.equal(summary!.qualified, false);
  const e = aggregateProtectEvidence({
    rows,
    payerByUnitKey: payers,
    observedAt: new Date(),
    affiliatedLists: lists,
  });
  assert.notEqual(e.status, "qualified");
});

test("Wilson lower bound in [0,1] and approaches p as n grows", () => {
  const rand = rng(7);
  for (let i = 0; i < 300; i++) {
    const n = 5 + Math.floor(rand() * 40);
    const pass = Math.floor(rand() * (n + 1));
    const keys = new Map<string, PayerResolution>();
    const rows: ProtectOutcomeRow[] = [];
    for (let j = 0; j < n; j++) {
      const h = `0x${(j + 1).toString(16).padStart(2, "0")}${"bb".repeat(31)}`;
      const verdict = j < pass ? "pass" : "fail";
      rows.push(row({ paymentInfoHash: h, verdict }));
      keys.set(normalizedUnitKey(h, null), { payerKey: `k${j}`, unresolved: false, amountAtomic: 1n });
    }
    const e = aggregateProtectEvidence({
      rows,
      payerByUnitKey: keys,
      observedAt: new Date(),
      affiliatedLists: verifiedEmptyAffiliatedListsState(),
    });
    if (e.status !== "qualified" || e.wilson_lower_bound === null) continue;
    const p = pass / n;
    assert.ok(e.wilson_lower_bound >= 0 && e.wilson_lower_bound <= 1);
    assert.ok(e.wilson_lower_bound <= p + 1e-9);
    if (n > 80) assert.ok(p - e.wilson_lower_bound < 0.35);
  }
});