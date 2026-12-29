import assert from "node:assert/strict";
import { test } from "node:test";
import { decidePayer } from "@/lib/decision/rules";
import { rulesVersionAt } from "@/lib/decision/rules-version";
import type { SellerFacts } from "@/lib/decision/types";
import type { PaytoChangeSignals } from "@/lib/decision/payto-change";

const base: SellerFacts = {
  l0: { status: "pass", observed_at: "2026-11-30T00:00:00.000Z", dialect: "v2", fail_reason: null },
  l1: {
    n_delivered: 1,
    n_settled: 1,
    n_attempts: 1,
    n_inconclusive: 0,
    n_probe_error: 0,
    p50_ms: 100,
    p95_ms: 100,
    last_purchase_id: "eip155:8453:0xtx",
    observed_at: "2026-11-29T00:00:00.000Z",
    last_attempt_at: "2026-11-29T00:00:00.000Z",
  },
  l2: {
    status: "conform",
    declaration_hash: null,
    response_hash: null,
    diff_hash: null,
    missing_keys: null,
    observed_at: "2026-11-29T00:00:00.000Z",
  },
  availability_7d: 1,
  availability_30d: 1,
  offer_stability: "stable",
  payees: [],
  settlement_30d_real: 1,
  settlement_30d_raw: 1,
  settlement_30d_test: 0,
  settlement_30d_measurement: 0,
  unique_payers_30d_real: 1,
  wash_dominated: false,
};

// The purchase dates above are fixed, so the clock is fixed too. An open clock turns them stale after 30 days.
const NOW = new Date("2026-12-05T00:00:00.000Z");

const signal: PaytoChangeSignals = {
  unverified: true,
  declared: false,
  previousPayTo: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  currentPayTo: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  network: "eip155:8453",
};

test("rules_version bumped for payto_changed_unverified", () => {
  assert.equal(rulesVersionAt(new Date("2026-12-04T23:59:59.000Z")), "2026-11-30.1");
  assert.equal(rulesVersionAt(new Date("2026-12-05T00:00:00.000Z")), "2026-12-05.1");
});

test("payto_changed_unverified adds WARN without BLOCK", () => {
  const d = decidePayer(base, { now: NOW, paytoChange: signal, l1Timeline: { n_counted: 1, n_paid_undelivered: 0, n_paid_undelivered_since_delivery: 0, latest_counted: { at: "2026-11-29T00:00:00.000Z", delivered: true }, last_delivered_at: "2026-11-29T00:00:00.000Z", last_signed_attempt_at: "2026-11-29T00:00:00.000Z" } });
  assert.equal(d.recommendation, "WARN");
  assert.ok(d.reason_codes.includes("payto_changed_unverified"));
});

test("payto_changed_declared does not change recommendation alone", () => {
  const declaredOnly: PaytoChangeSignals = { ...signal, unverified: false, declared: true };
  const d = decidePayer(base, {
    now: NOW,
    paytoChange: declaredOnly,
    l1Timeline: {
      n_counted: 1,
      n_paid_undelivered: 0,
      n_paid_undelivered_since_delivery: 0,
      latest_counted: { at: "2026-11-29T00:00:00.000Z", delivered: true },
      last_delivered_at: "2026-11-29T00:00:00.000Z",
      last_signed_attempt_at: "2026-11-29T00:00:00.000Z",
    },
  });
  assert.equal(d.recommendation, "ALLOW");
  assert.ok(d.reason_codes.includes("payto_changed_declared"));
});