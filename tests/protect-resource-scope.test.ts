// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-resource-scope.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { protectConsecutiveFailBlock } from "@/lib/protect/consecutive-fail";
import type { ProtectOutcomeRow } from "@/lib/protect/evidence";
import { aggregateProtectEvidence } from "@/lib/protect/evidence";
import { normalizedUnitKey } from "@/lib/protect/outcome-report";
import { verifiedEmptyAffiliatedListsState } from "@/lib/protect/affiliated-lists";
import { applyProtectVerdictAdjust } from "@/lib/protect/verdict-adjust";
import { protectResourceKeyFromCanonicalUrl } from "@/lib/protect/origin-key";
import { filterProtectRowsForResourceKey } from "@/lib/protect/outcomes-read";
import { protectRankingBlendEnabled } from "@/lib/protect/config";
import { toPublicProtectEvidence } from "@/lib/protect/evidence-public";
import { __protectSupportedFromRowsForTests } from "@/lib/protect/request-evidence";

const OBSERVED = new Date("2026-12-19T12:00:00.000Z");
const RECEIVER = "0x1111111111111111111111111111111111111111";
const RESOURCE_A = "seller.example/a";
const RESOURCE_B = "seller.example/b";

function failRow(origin: string, i: number, paymentInfoHash: string): ProtectOutcomeRow {
  return {
    idempotencyKey: `0x${(i + 1).toString(16).padStart(2, "0")}${"aa".repeat(31)}`,
    paymentInfoHash,
    itemIndex: null,
    lane: "lite",
    amount: "1000000",
    verdict: "fail",
    reasonCodes: ["body_reveal"],
    captureTxHash: null,
    voidTxHash: null,
    decidedAt: new Date(OBSERVED.getTime() - i * 60_000).toISOString(),
    affiliated: false,
    origin,
    receiver: RECEIVER,
    chain: "eip155:8453",
  };
}

function payersFor(rows: ProtectOutcomeRow[], keys: string[]): Map<string, { payerKey: string | null; unresolved: boolean }> {
  const m = new Map<string, { payerKey: string | null; unresolved: boolean }>();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    const unitKey = normalizedUnitKey(r.paymentInfoHash, r.itemIndex);
    m.set(unitKey, { payerKey: keys[i] ?? null, unresolved: !keys[i] });
  }
  return m;
}

test("protectResourceKeyFromCanonicalUrl matches catalog resource_key shape", () => {
  assert.equal(protectResourceKeyFromCanonicalUrl("https://seller.example/a"), RESOURCE_A);
  assert.equal(protectResourceKeyFromCanonicalUrl("https://seller.example/b"), RESOURCE_B);
});

test("filterProtectRowsForResourceKey drops another resource on the same host", () => {
  const rows: ProtectOutcomeRow[] = [];
  for (let i = 0; i < 5; i++) {
    rows.push(
      failRow(RESOURCE_A, i, `0x${(i + 10).toString(16).padStart(2, "0")}${"bb".repeat(31)}`),
    );
  }
  const scoped = filterProtectRowsForResourceKey(rows, RESOURCE_B);
  assert.equal(scoped.length, 0);
  assert.equal(
    protectConsecutiveFailBlock({
      rows: scoped,
      payerByUnitKey: payersFor(scoped, []),
      observedAt: OBSERVED,
    }),
    false,
  );
});

test("toPublicProtectEvidence keeps count_bucket for insufficient_independence", () => {
  const ev = aggregateProtectEvidence({
    rows: [
      {
        idempotencyKey: "0x" + "99".repeat(32),
        paymentInfoHash: "0x" + "99".repeat(32),
        itemIndex: null,
        lane: "lite",
        amount: "1",
        verdict: "pass",
        reasonCodes: [],
        captureTxHash: null,
        voidTxHash: null,
        decidedAt: new Date().toISOString(),
        affiliated: false,
        origin: "seller.example/z",
        receiver: RECEIVER,
        chain: "eip155:8453",
      },
    ],
    payerByUnitKey: new Map(),
    observedAt: new Date(),
    affiliatedLists: { ok: false },
  });
  assert.equal(ev.status, "insufficient_independence");
  assert.equal(ev.count_bucket, "1-2");
  assert.equal(toPublicProtectEvidence(ev).count_bucket, "1-2");
  assert.equal(ev.last_decided_at, null);
});

test("insufficient_independence masks last_decided_at when lists are available", () => {
  const decidedAt = "2026-12-01T12:00:00.000Z";
  const lists = verifiedEmptyAffiliatedListsState();
  const ev = aggregateProtectEvidence({
    rows: [
      {
        idempotencyKey: "0x" + "99".repeat(32),
        paymentInfoHash: "0x" + "99".repeat(32),
        itemIndex: null,
        lane: "lite",
        amount: "1",
        verdict: "pass",
        reasonCodes: [],
        captureTxHash: null,
        voidTxHash: null,
        decidedAt,
        affiliated: false,
        origin: "seller.example/z",
        receiver: RECEIVER,
        chain: "eip155:8453",
      },
    ],
    payerByUnitKey: new Map([
      [
        normalizedUnitKey("0x" + "99".repeat(32), null),
        { payerKey: "p1", unresolved: false, amountAtomic: 1n },
      ],
    ]),
    observedAt: new Date("2026-12-18T00:00:00.000Z"),
    affiliatedLists: lists,
  });
  assert.equal(ev.status, "insufficient_independence");
  assert.equal(ev.resolved_30d, null);
  assert.equal(ev.last_decided_at, null);
});

test("protect_supported false when only affiliated rows remain after exclusion", () => {
  const lists = verifiedEmptyAffiliatedListsState();
  const row: ProtectOutcomeRow = {
    idempotencyKey: "0x" + "77".repeat(32),
    paymentInfoHash: "0x" + "77".repeat(32),
    itemIndex: null,
    lane: "lite",
    amount: "1",
    verdict: "pass",
    reasonCodes: [],
    captureTxHash: null,
    voidTxHash: null,
    decidedAt: new Date().toISOString(),
    affiliated: true,
    origin: "seller.example/r",
    receiver: RECEIVER,
    chain: "eip155:8453",
  };
  assert.equal(
    __protectSupportedFromRowsForTests([row], lists, new Map()),
    false,
  );
});

test("blend on: sibling resource five-fail streak does not BLOCK this resource", () => {
  const saved = process.env.PROTECT_RANKING_BLEND_ENABLED;
  process.env.PROTECT_RANKING_BLEND_ENABLED = "true";
  assert.equal(protectRankingBlendEnabled(), true);
  try {
    const rowsA: ProtectOutcomeRow[] = [];
    const keys: string[] = [];
    for (let i = 0; i < 5; i++) {
      const h = `0x${(i + 10).toString(16).padStart(2, "0")}${"bb".repeat(31)}`;
      rowsA.push(failRow(RESOURCE_A, i, h));
      keys.push(`payer-${i % 3}`);
    }
    const allRows = [
      ...rowsA,
      {
        ...failRow(RESOURCE_B, 0, "0x" + "cc".repeat(32)),
        verdict: "pass" as const,
        decidedAt: OBSERVED.toISOString(),
      },
    ];
    const scopedB = filterProtectRowsForResourceKey(allRows, RESOURCE_B);
    const payers = payersFor(rowsA, keys);
    assert.equal(
      protectConsecutiveFailBlock({
        rows: scopedB,
        payerByUnitKey: payers,
        observedAt: OBSERVED,
      }),
      false,
    );
    const evidence = aggregateProtectEvidence({
      rows: scopedB,
      payerByUnitKey: new Map(),
      observedAt: OBSERVED,
      vet402WilsonLb: 0.9,
      vet402Settled30d: 1,
      affiliatedLists: verifiedEmptyAffiliatedListsState(),
    });
    const out = applyProtectVerdictAdjust({
      recommendation: "ALLOW",
      reason_codes: ["l0_pass"],
      evidence,
      consecutiveFailBlock: false,
    });
    assert.equal(out.recommendation, "ALLOW");
    assert.equal(out.reason_codes.includes("protect_high_failure_rate"), false);
  } finally {
    if (saved === undefined) delete process.env.PROTECT_RANKING_BLEND_ENABLED;
    else process.env.PROTECT_RANKING_BLEND_ENABLED = saved;
  }
});

test("OpenAPI documents last_decided_at only for qualified protect evidence", () => {
  const openapi = readFileSync(join(process.cwd(), "docs/openapi.yaml"), "utf8");
  assert.match(
    openapi,
    /last_decided_at:[\s\S]*?null when counts are masked \(insufficient_independence or no_data\)/,
    "ProtectEvidencePublicV1 last_decided_at description",
  );
});