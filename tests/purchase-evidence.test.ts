// T3.1: purchase count and days since the last purchase, next to the verdict. Display only.
import "./helpers/css-module-stub";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { daysSinceIso, purchaseEvidenceLine, stalePurchaseEvidence } from "@/lib/verdict/purchase-evidence";
import { verdictCardDataFromCheck } from "@/lib/verdict/card-data";
import type { CheckJson } from "@/lib/verdict/fetch-check";
import { L1_FRESH_DAYS } from "@/lib/decision/rules";
import { verdictWhy } from "@/lib/home/verdict-why";

const read = (p: string) => readFileSync(p, "utf8");

const windowed = (
  purchaseCount: number,
  daysSinceLastPurchase: number | null,
  daysSinceLastDelivery: number | null = null,
) =>
  purchaseEvidenceLine({ purchaseCount, daysSinceLastPurchase, daysSinceLastDelivery, windowDays: 30 });

test("one paid check 2 days ago is not thin: the last signed purchase is under 14 days", () => {
  const line = windowed(1, 2, 2);
  assert.equal(line, "1 paid check in 30 days, last purchase 2 days ago");
  assert.doesNotMatch(line, /thin evidence|stale evidence/);
});

test("last purchase 20 days ago with several paid checks: age only, not stale", () => {
  const line = windowed(4, 20, 20);
  assert.match(line, /4 paid checks in 30 days/);
  assert.match(line, /last purchase 20 days ago/);
  assert.doesNotMatch(line, /stale evidence|thin evidence/);
});

test("enough paid checks and a recent last purchase: count and age, no thin or stale label", () => {
  const line = windowed(5, 3, 3);
  assert.equal(line, "5 paid checks in 30 days, last purchase 3 days ago");
  assert.doesNotMatch(line, /thin evidence|stale evidence/);
});

test("thin at 14+ days; stale only when delivery age is over fresh_days", () => {
  const thinOnly = windowed(1, 21.3, 21.3);
  assert.match(thinOnly, /1 paid check in 30 days, last purchase 21 days ago/);
  assert.match(thinOnly, /thin evidence/);
  assert.doesNotMatch(thinOnly, /stale evidence/);
  assert.doesNotMatch(windowed(3, 30, 30), /stale evidence/);
  assert.match(windowed(3, 30, 30.1), /stale evidence/);
  assert.doesNotMatch(windowed(3, 14, 14), /thin evidence|stale evidence/);
  assert.doesNotMatch(windowed(1, 13.9, 13.9), /thin evidence|stale evidence/);
});

test("stalePurchaseEvidence matches l1_stale: strictly older than L1_FRESH_DAYS on last delivery", () => {
  assert.equal(stalePurchaseEvidence({ purchaseCount: 1, daysSinceLastPurchase: 40, daysSinceLastDelivery: L1_FRESH_DAYS, windowDays: 30 }), false);
  assert.equal(stalePurchaseEvidence({ purchaseCount: 1, daysSinceLastPurchase: 40, daysSinceLastDelivery: L1_FRESH_DAYS + 0.1, windowDays: 30 }), true);
});

test("a signed purchase outside the 30-day window is stale, not thin", () => {
  const line = purchaseEvidenceLine({ purchaseCount: 0, daysSinceLastPurchase: 40, daysSinceLastDelivery: 40, windowDays: 30 });
  assert.equal(line, "0 paid checks in 30 days, last purchase 40 days ago (stale evidence, last delivery 40 days ago)");
  assert.doesNotMatch(line, /thin evidence/);
  const onTheEdge = purchaseEvidenceLine({ purchaseCount: 1, daysSinceLastPurchase: 30, daysSinceLastDelivery: 30, windowDays: 30 });
  assert.match(onTheEdge, /thin evidence/);
  assert.doesNotMatch(onTheEdge, /stale evidence/);
  const justOutside = purchaseEvidenceLine({ purchaseCount: 1, daysSinceLastPurchase: 30.1, daysSinceLastDelivery: 30.1, windowDays: 30 });
  assert.doesNotMatch(justOutside, /thin evidence/);
  assert.match(justOutside, /stale evidence/);
});

test("days come from last_paid_test_at and as_of, not from days_since_last_delivery", () => {
  const asOf = "2026-12-11T12:18:20.518Z";
  const lastPaid = "2026-11-20T06:02:13.770Z";
  assert.equal(daysSinceIso(lastPaid, asOf), 21.3);
  const check = {
    recommendation: "ALLOW",
    reason_codes: ["l0_pass", "l1_delivered"],
    reasons: [],
    canonical_url: "https://api.example.com/v1/x",
    as_of: asOf,
    evidence_age: {
      last_delivered_at: "2026-12-01T00:00:00.000Z",
      days_since_last_delivery: 10.5,
      last_paid_test_at: lastPaid,
      tier: "aging",
    },
    delivery: { paid_attempts: 1, delivered: 1, window_days: 30, last_attempt_at: "2026-12-10T00:00:00.000Z" },
    l1_purchases: [],
  } as unknown as CheckJson;
  const data = verdictCardDataFromCheck(check, "https://api.example.com/v1/x", "https://vet402.com/api/v1/check?url=x");
  assert.equal(data.daysSinceLastPurchase, 21.3);
  assert.equal(data.daysSinceLastDelivery, 10.5);
  assert.equal(
    purchaseEvidenceLine({
      purchaseCount: data.paidAttempts,
      daysSinceLastPurchase: data.daysSinceLastPurchase,
      daysSinceLastDelivery: data.daysSinceLastDelivery,
      windowDays: data.windowDays,
    }),
    "1 paid check in 30 days, last purchase 21 days ago (thin evidence)",
  );
});

test("missing last_paid_test_at does not use delivery.last_attempt_at", () => {
  const asOf = "2026-12-11T12:18:20.518Z";
  const check = {
    recommendation: "ALLOW",
    reason_codes: ["l0_pass"],
    reasons: [],
    canonical_url: "https://api.example.com/v1/x",
    as_of: asOf,
    evidence_age: {
      last_delivered_at: null,
      days_since_last_delivery: null,
      last_paid_test_at: null,
      tier: "none",
    },
    delivery: { paid_attempts: 0, delivered: 0, window_days: 30, last_attempt_at: "2026-12-10T00:00:00.000Z" },
    l1_purchases: [],
  } as unknown as CheckJson;
  const data = verdictCardDataFromCheck(check, "https://api.example.com/v1/x", "https://vet402.com/api/v1/check?url=x");
  assert.equal(data.daysSinceLastPurchase, null);
  assert.equal(
    purchaseEvidenceLine({
      purchaseCount: data.paidAttempts,
      daysSinceLastPurchase: data.daysSinceLastPurchase,
      daysSinceLastDelivery: data.daysSinceLastDelivery,
      windowDays: data.windowDays,
    }),
    "0 paid checks in 30 days, no signed purchase on record (thin evidence)",
  );
});

test("the three verdict surfaces call the same display function", () => {
  const card = read("src/components/site/verdict/VerdictCardView.tsx");
  assert.match(card, /data-testid="verdict-purchase-evidence"/);
  assert.match(card, /purchaseEvidenceLine\(/);
  assert.match(read("src/components/site/home/HomeSamples.tsx"), /verdictWhy\(row\)/);
  assert.match(read("src/app/check/page.tsx"), /<SellerVerdictCard\b/);
  assert.match(read("src/app/observatory/e/[id]/page.tsx"), /<SellerVerdictCard\b/);
  assert.match(read("src/components/site/verdict/SellerVerdictCard.tsx"), /<VerdictCardView\b/);
  assert.doesNotMatch(card, /\b(we|our|us)\b/i);
  assert.doesNotMatch(read("src/components/site/home/VerdictPill.tsx"), /\b(we|our|us)\b/i);
});

test("verdictWhy does not call a partial count a complete delivery", () => {
  assert.equal(
    verdictWhy({ topReason: "l2_mismatch", delivered: 2, attempts: 2, counted: 0 }),
    "answer did not match its spec",
  );
  assert.equal(
    verdictWhy({ topReason: "l1_inconclusive", delivered: 2, attempts: 2, counted: 0 }),
    "tried to buy, result inconclusive",
  );
  assert.equal(
    verdictWhy({ topReason: "l1_paid_result_unseen", delivered: 0, attempts: 2, counted: 0 }),
    "paid, result not seen",
  );
  assert.equal(
    verdictWhy({ topReason: "other", delivered: 2, attempts: 2, counted: 0 }),
    "see the record",
  );
  assert.equal(
    verdictWhy({ topReason: "other", delivered: 2, attempts: 2, counted: 2 }),
    "see the record",
  );
  assert.equal(verdictWhy({ topReason: null, delivered: 2, attempts: 2, counted: 2 }), "see the record");
  for (const topReason of ["l1_delivered", "l2_conform", "l2_conform_no_required_keys", "l0_pass"]) {
    assert.equal(verdictWhy({ topReason, delivered: 5, attempts: 5, counted: 5 }), "5 of 5 delivered", `ALLOW headed by ${topReason}`);
  }
  for (const topReason of ["l1_delivered", "l2_conform", "l2_conform_no_required_keys", "l0_pass"] as const) {
    assert.equal(
      verdictWhy({ topReason, delivered: 2, attempts: 2, counted: 0 }),
      "see the record",
      `partial count headed by ${topReason}`,
    );
  }
  assert.equal(verdictWhy({ topReason: null, delivered: 2, attempts: 2, counted: 0 }), "see the record");
  assert.equal(
    verdictWhy({ topReason: "l2_mismatch_unexplained", delivered: 2, attempts: 2, counted: 0 }),
    "answer did not match its spec",
  );
  assert.equal(verdictWhy({ topReason: null, delivered: 1, attempts: 2, counted: 2 }), "1 of 2 delivered");
  assert.equal(verdictWhy({ topReason: "other", delivered: 1, attempts: 3, counted: 2 }), "see the record");
  assert.equal(verdictWhy({ topReason: null, delivered: 2, attempts: 3, counted: 1 }), "see the record");
  assert.equal(verdictWhy({ topReason: null, delivered: 3, attempts: 3, counted: 3 }), "see the record");
  assert.equal(
    verdictWhy({ topReason: "l1_delivered", delivered: 2, attempts: 4, counted: 2 }),
    "see the record",
  );
  assert.equal(
    verdictWhy({ topReason: null, delivered: 0, attempts: 0, counted: 0 }),
    "",
  );
  assert.equal(
    verdictWhy({ topReason: "some_other_code", delivered: 3, attempts: 3, counted: 3 }),
    "see the record",
  );
  const src = read("src/lib/home/verdict-why.ts");
  assert.equal(/\b(we|our|us)\b/i.test(src), false);
});

test("the stale flag names the delivery age when the last signed purchase is recent", () => {
  const line = purchaseEvidenceLine({ purchaseCount: 5, daysSinceLastPurchase: 3, daysSinceLastDelivery: 40, windowDays: 30 });
  assert.equal(line, "5 paid checks in 30 days, last purchase 3 days ago (stale evidence, last delivery 40 days ago)");
});
