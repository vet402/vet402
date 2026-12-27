// ============================================================
// F19: verdict alternatives on WARN/BLOCK (2026-11-29).
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDecision } from "@/lib/decision/decide";
import type { SellerFacts } from "@/lib/decision/types";
import { pickVerdictAlternatives } from "@/lib/alternatives/rank";
import type { VerdictAlternativesIndexRow } from "@/lib/alternatives/types";
import { keysForListing } from "@/lib/alternatives/match";

const SCHEMA_A = { type: "object", properties: { input: { type: "object" } } };

function poolRow(
  partial: Partial<VerdictAlternativesIndexRow> & Pick<VerdictAlternativesIndexRow, "endpointId" | "resourceUrl">,
): VerdictAlternativesIndexRow {
  const { schemaHash, categoryKey } = keysForListing(partial.resourceUrl, SCHEMA_A);
  return {
    host: partial.host ?? "alt.example",
    network: partial.network ?? "eip155:8453",
    deliveredCount: partial.deliveredCount ?? 3,
    lastDeliveredAt: partial.lastDeliveredAt ?? "2026-11-20T12:00:00.000Z",
    recommendation: partial.recommendation ?? "ALLOW",
    schemaHash: partial.schemaHash ?? schemaHash,
    categoryKey: partial.categoryKey ?? categoryKey,
    ...partial,
    inputShapeHash: partial.inputShapeHash ?? null,
    payTo: partial.payTo ?? null,
  };
}

const INDEX = {
  rows: [
    poolRow({
      endpointId: "good-1",
      resourceUrl: "https://alt.example/weather",
      deliveredCount: 5,
      host: "alt.example",
    }),
    poolRow({
      endpointId: "bad-delivered-0",
      resourceUrl: "https://other.example/weather",
      deliveredCount: 0,
      recommendation: "ALLOW",
    }),
    poolRow({
      endpointId: "block-seller",
      resourceUrl: "https://blocked.example/weather",
      recommendation: "BLOCK",
      deliveredCount: 2,
    }),
  ],
};

test("BLOCK on the subject returns ALLOW alternatives with delivery in the window", () => {
  const subjectUrl = "https://blocked.example/forecast";
  const match = keysForListing(subjectUrl, SCHEMA_A);
  match.categoryKey = INDEX.rows[0]!.categoryKey;
  const alts = pickVerdictAlternatives(
    {
      recommendation: "BLOCK",
      observatoryId: "subject-1",
      resourceUrl: subjectUrl,
      match,
    },
    INDEX,
  );
  assert.equal(alts.length, 1);
  assert.equal(alts[0]!.host, "alt.example");
  assert.ok(alts[0]!.deliveredCount >= 1);
});

test("non-delivered sellers and non-ALLOW recommendations stay out of the pool", () => {
  const match = keysForListing("https://x.example/weather", SCHEMA_A);
  match.categoryKey = INDEX.rows[0]!.categoryKey;
  const alts = pickVerdictAlternatives(
    {
      recommendation: "WARN",
      observatoryId: "subject-2",
      resourceUrl: "https://x.example/weather",
      match,
    },
    INDEX,
  );
  const hosts = alts.map((a) => a.host);
  assert.ok(!hosts.includes("blocked.example"));
  assert.ok(alts.every((a) => a.deliveredCount >= 1));
});

test("ALLOW on the subject yields an empty alternatives array", () => {
  const alts = pickVerdictAlternatives(
    {
      recommendation: "ALLOW",
      observatoryId: "subject-3",
      resourceUrl: "https://x.example/weather",
      match: keysForListing("https://x.example/weather", SCHEMA_A),
    },
    INDEX,
  );
  assert.deepEqual(alts, []);
});

test("buildDecision leaves existing recommendation fields and adds empty alternatives", () => {
  const subject = {
    type: "resource" as const,
    id: "r".repeat(64),
    endpoint_id: "e".repeat(64),
    observatory_id: "00000000-0000-0000-0000-000000000002",
    canonical_url: "https://fail.example/x",
    method: "GET",
  };
  const seller: SellerFacts = {
    l0: { status: "fail", observed_at: "2026-11-01T00:00:00Z", dialect: null, fail_reason: null },
    l1: {
      n_attempts: 1,
      n_settled: 1,
      n_delivered: 0,
      n_inconclusive: 0,
      n_probe_error: 0,
      p50_ms: null,
      p95_ms: null,
      last_purchase_id: null,
      observed_at: "2026-11-01T00:00:00Z",
      last_attempt_at: "2026-11-01T00:00:00Z",
    },
    l2: {
      status: "undeclared",
      declaration_hash: null,
      response_hash: null,
      diff_hash: null,
      missing_keys: null,
      observed_at: null,
    },
    availability_7d: 0,
    availability_30d: 0,
    offer_stability: "stable",
    payees: [],
    settlement_30d_real: 0,
    settlement_30d_raw: 0,
    settlement_30d_test: 0,
    settlement_30d_measurement: 0,
    unique_payers_30d_real: 0,
    wash_dominated: false,
  };
  const d = buildDecision({
    role: "payer",
    subject,
    facts: seller,
    options: {},
    score: null,
    registry: { status: "off", tx_hash: null },
  });
  assert.equal(d.recommendation, "BLOCK");
  assert.ok(d.reason_codes.includes("l0_fail"));
  assert.deepEqual(d.alternatives, []);
});