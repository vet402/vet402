// ============================================================
// F19 (2026-12-07): alternatives on the first check of a WARN/BLOCK listing.
//
// Production sweep 2026-12-07: 56 WARN/BLOCK answers on Base, 0 with alternatives,
// although ALLOW sellers of the same use had delivered in the window.
//  1. The gate confirmed candidates only after the response, per instance, so the
//     first check of a listing (the one safePay makes before paying) always got [].
//  2. The index kept 1200 rows sorted by delivered count then URL. Most sellers
//     have delivered once, so the pool was the alphabetically first half.
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { keysForListing } from "@/lib/alternatives/match";
import { settledVerdictAlternativesOf } from "@/lib/alternatives/pick";
import { capIndexRows, MAX_INDEX_ROWS } from "@/lib/alternatives/index-read";
import { productionAlternativeGate, resetAlternativeConfirmForTest } from "@/lib/alternatives/confirm";
import type { VerdictAlternativesIndex, VerdictAlternativesIndexRow } from "@/lib/alternatives/types";
import { setAfterResponseSchedulerForTest } from "@/lib/util/after-response";

function row(endpointId: string, resourceUrl: string, host: string, deliveredCount: number, lastDeliveredAt = "2026-11-25T00:00:00.000Z"): VerdictAlternativesIndexRow {
  const { categoryKey } = keysForListing(resourceUrl, null);
  return {
    endpointId,
    host,
    resourceUrl,
    network: "eip155:8453",
    deliveredCount,
    lastDeliveredAt,
    recommendation: "ALLOW",
    schemaHash: null,
    categoryKey,
    inputShapeHash: null,
    payTo: null,
  };
}

function index(rows: VerdictAlternativesIndexRow[]): VerdictAlternativesIndex {
  return { asOf: "2026-12-07T00:00:00.000Z", windowDays: 30, rows };
}

const SUBJECT = {
  recommendation: "WARN" as const,
  observatoryId: "subject",
  resourceUrl: "https://s.example/v1/html-to-markdown",
};

test("first check: confirmed ALLOW alternatives come back in the same answer", async () => {
  setAfterResponseSchedulerForTest((t) => void t());
  resetAlternativeConfirmForTest(async (id) => id !== "no");
  try {
    const idx = index([
      row("a", "https://a.example/v1/markdown", "a.example", 2),
      row("no", "https://no.example/markdown", "no.example", 9),
      row("b", "https://b.example/convert/markdown", "b.example", 1),
    ]);
    const alts = await settledVerdictAlternativesOf(SUBJECT, idx, productionAlternativeGate, 1000);
    assert.deepEqual(
      alts.map((a) => a.host),
      ["a.example", "b.example"],
    );
  } finally {
    setAfterResponseSchedulerForTest(null);
    resetAlternativeConfirmForTest();
  }
});

test("first check: a slow confirmation does not hold the answer past the budget, and is kept for the next check", async () => {
  setAfterResponseSchedulerForTest((t) => void t());
  let release!: () => void;
  const gateOpen = new Promise<void>((r) => (release = r));
  resetAlternativeConfirmForTest(async () => {
    await gateOpen;
    return true;
  });
  try {
    const idx = index([row("a", "https://a.example/v1/markdown", "a.example", 2)]);
    const t0 = Date.now();
    const first = await settledVerdictAlternativesOf(SUBJECT, idx, productionAlternativeGate, 50);
    assert.ok(Date.now() - t0 < 1000, "answered within the budget");
    assert.deepEqual(first, []);
    release();
    await new Promise((r) => setTimeout(r, 10));
    const second = await settledVerdictAlternativesOf(SUBJECT, idx, productionAlternativeGate, 50);
    assert.deepEqual(
      second.map((a) => a.host),
      ["a.example"],
    );
  } finally {
    setAfterResponseSchedulerForTest(null);
    resetAlternativeConfirmForTest();
  }
});

test("index keeps every ALLOW row of today's pool size, not only the alphabetically first 1200", () => {
  const rows: VerdictAlternativesIndexRow[] = [];
  for (let i = 0; i < 3000; i++) {
    const h = `h${String(i).padStart(4, "0")}.example`;
    rows.push(row(`e${i}`, `https://${h}/markdown`, h, 1));
  }
  const kept = capIndexRows(rows);
  assert.ok(MAX_INDEX_ROWS >= 3000);
  assert.equal(kept.length, 3000);
  assert.ok(kept.some((r) => r.host === "h2999.example"), "late-alphabet seller stays in the pool");
});

test("when the cap is reached, more recent deliveries win over URL order", () => {
  const rows = [
    row("old", "https://a-old.example/markdown", "a-old.example", 1, "2026-11-08T00:00:00.000Z"),
    row("new", "https://z-new.example/markdown", "z-new.example", 1, "2026-12-05T00:00:00.000Z"),
  ];
  const kept = capIndexRows(rows, 1);
  assert.deepEqual(
    kept.map((r) => r.endpointId),
    ["new"],
  );
});
