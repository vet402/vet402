// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-blend-anomaly.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  aggregateProtectEvidence,
  type ProtectOutcomeRow,
  type PayerResolution,
} from "@/lib/protect/evidence";
import { normalizedUnitKey } from "@/lib/protect/outcome-report";
import { verifiedEmptyAffiliatedListsState } from "@/lib/protect/affiliated-lists";
import {
  evaluateProtectBlendAnomaly,
  maybeLogProtectBlendAnomaly,
} from "@/lib/protect/blend-anomaly";

const saved: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(saved)) delete saved[k];
});

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function passRows(
  n: number,
  decidedAt: Date,
  amount: string,
): { rows: ProtectOutcomeRow[]; payers: Map<string, PayerResolution> } {
  const rows: ProtectOutcomeRow[] = [];
  const payers = new Map<string, PayerResolution>();
  for (let j = 0; j < n; j++) {
    const h = `0x${(j + 1).toString(16).padStart(2, "0")}${"aa".repeat(31)}`;
    rows.push({
      idempotencyKey: h,
      paymentInfoHash: h,
      itemIndex: null,
      lane: "lite",
      amount,
      verdict: "pass",
      reasonCodes: [],
      captureTxHash: null,
      voidTxHash: null,
      decidedAt: decidedAt.toISOString(),
      affiliated: false,
      origin: "seller.example",
      receiver: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      chain: "eip155:8453",
    });
    payers.set(normalizedUnitKey(h, null), {
      payerKey: `pk${j}`,
      unresolved: false,
      amountAtomic: BigInt(amount),
    });
  }
  return { rows, payers };
}

test("lower_bound_spike when many outcomes appear inside 24h and blend is on", () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  const observedAt = new Date("2026-12-19T12:00:00.000Z");
  const recent = new Date(observedAt.getTime() - 6 * 60 * 60 * 1000);
  const { rows, payers } = passRows(20, recent, "1000000");
  const input = {
    rows,
    payerByUnitKey: payers,
    observedAt,
    vet402WilsonLb: 0,
    vet402Settled30d: 0,
    affiliatedLists: verifiedEmptyAffiliatedListsState(),
  };
  const prior = aggregateProtectEvidence({
    ...input,
    observedAt: new Date(observedAt.getTime() - 24 * 60 * 60 * 1000),
  });
  const cur = aggregateProtectEvidence(input);
  const delta = (cur.protect_adjusted_lower_bound ?? 0) - (prior.protect_adjusted_lower_bound ?? 0);
  assert.ok(delta > 0.25, `delta=${delta} prior=${prior.protect_adjusted_lower_bound} cur=${cur.protect_adjusted_lower_bound}`);
  assert.equal(evaluateProtectBlendAnomaly({ origin: "seller.example", input }), "lower_bound_spike");
});

test("payer_boundary_surge thresholds (spec 3.1(e))", async () => {
  const { protectBlendAnomalyReasonFromDeltas } = await import("@/lib/protect/blend-anomaly");
  assert.equal(
    protectBlendAnomalyReasonFromDeltas({
      lowerBoundDelta: 0.1,
      distinctPayersDelta: 5,
      maxPayerShare30d: 0.47,
    }),
    "payer_boundary_surge",
  );
  assert.equal(
    protectBlendAnomalyReasonFromDeltas({
      lowerBoundDelta: 0.1,
      distinctPayersDelta: 4,
      maxPayerShare30d: 0.47,
    }),
    null,
  );
});

test("maybeLogProtectBlendAnomaly emits protect.blend.anomaly", () => {
  setEnv("PROTECT_RANKING_BLEND_ENABLED", "true");
  const logs: string[] = [];
  const orig = console.log;
  console.log = (line: string) => {
    logs.push(line);
  };
  try {
    const observedAt = new Date("2026-12-19T12:00:00.000Z");
    const recent = new Date(observedAt.getTime() - 6 * 60 * 60 * 1000);
    const { rows, payers } = passRows(20, recent, "1000000");
    const input = {
      rows,
      payerByUnitKey: payers,
      observedAt,
      vet402WilsonLb: 0,
      vet402Settled30d: 0,
      affiliatedLists: verifiedEmptyAffiliatedListsState(),
    };
    maybeLogProtectBlendAnomaly({ origin: "seller.example", input });
    const line = logs.find((l) => l.includes("protect.blend.anomaly"));
    assert.ok(line);
    assert.match(line!, /lower_bound_spike/);
  } finally {
    console.log = orig;
  }
});