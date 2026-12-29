// pending-words: 確認待ちの購入を「届いていない」と書かない（設計表・変異の材料）。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assembleSellerFacts,
  isAwaitingConfirmationRow,
  l1AwaitingConfirmationOf,
  l1NotCountedOf,
  l1TimelineOf,
  rowViewOf,
  type PurchaseInput,
  type SellerFactsInput,
} from "@/lib/decision/seller-facts";
import { decidePayer, l1BasisOf, type PayerOptions } from "@/lib/decision/rules";
import { buildDecision } from "@/lib/decision/decide";
import { evidenceAgeOf } from "@/lib/decision/reason-explain";
import {
  deliveredCallsLabel,
  evidenceLine,
  lastDeliveredLabel,
  verdictCardDataFromCheck,
} from "@/lib/verdict/card-data";
import { evidenceAgeSchema } from "@/lib/mcp/schemas";
import type { CheckJson } from "@/lib/verdict/fetch-check";
import { classifySellerRow, type SellerRowFacts } from "@/lib/sellers/fix-modes";

const NOW = new Date("2026-12-26T12:00:00.000Z");
const day = (offset: number) => new Date(NOW.getTime() - offset * 86_400_000).toISOString();

function pendingContentRow(at: string, over: Partial<SellerRowFacts> = {}): SellerRowFacts {
  return {
    endpointId: "e".repeat(64),
    status: "settle_claimed",
    httpStatusPaid: 200,
    payloadNonEmpty: true,
    txHash: `0x${"a".repeat(64)}`,
    attemptedAt: at,
    network: "eip155:8453",
    method: "GET",
    meta: null,
    schema: null,
    declaredInput: null,
    unpaidStatus: null,
    selection: null,
    verifyReason: null,
    amountUnits: "1000",
    payer: "0x" + "1".repeat(40),
    settlementConfirmed: null,
    authNonce: null,
    ...over,
  };
}

function purchaseFromFacts(f: SellerRowFacts, sellerView = classifySellerRow(f, { now: NOW.getTime() })): PurchaseInput {
  return {
    attemptedAt: f.attemptedAt,
    status: f.status,
    latencyMs: 100,
    httpStatusPaid: f.httpStatusPaid,
    payloadNonEmpty: f.payloadNonEmpty ?? null,
    l2Schema: null,
    txHash: f.txHash,
    network: f.network,
    amountUnits: f.amountUnits ?? null,
    payer: f.payer ?? null,
    settlementConfirmed: f.settlementConfirmed ?? null,
    authNonce: f.authNonce ?? null,
    sellerView: {
      bucket: sellerView.bucket,
      modeKey: sellerView.mode?.key ?? null,
      held: sellerView.held,
      money: sellerView.money,
      delivered: sellerView.delivered,
    },
  };
}

function decideWithPurchases(purchases: PurchaseInput[], lastDeliveredAt: string | null = null) {
  const input: SellerFactsInput = {
    probes: [{ probedAt: day(1), verdict: "pass", dialect: "v2", failReason: null, priceAmount: "1", priceAsset: null, payTo: "x" }],
    purchases,
    settlements30d: { raw: 0, real: 0, test: 0, uniquePayersReal: 0 },
    payees: [],
    declaredSchema: null,
    method: "GET",
    declaredInput: null,
    lastAttemptAt: purchases[0]?.attemptedAt ?? null,
    lastSignedAttemptAt: purchases[0]?.attemptedAt ?? null,
    lastDeliveredAt,
  };
  const timeline = l1TimelineOf(input, NOW.getTime());
  const facts = assembleSellerFacts(input, { l1Timeline: timeline });
  // 本番の呼び手（loadSellerFacts → decide）と同じく、数えない試行も渡す。
  const options: PayerOptions = { l1Timeline: timeline, l1NotCounted: l1NotCountedOf(input, NOW.getTime()), now: NOW };
  const d = decidePayer(facts, options);
  const basis = l1BasisOf(facts, options);
  const out = buildDecision({
    role: "payer",
    subject: {
      type: "resource",
      id: "r".repeat(64),
      endpoint_id: "e".repeat(64),
      observatory_id: "00000000-0000-0000-0000-000000000001",
      canonical_url: "https://example.com/x",
      method: "GET",
    },
    facts,
    options,
    score: null,
    registry: { status: "off", tx_hash: null },
    now: NOW,
  });
  return { d, basis, timeline, out, facts, input };
}

test("settle_claimed かつ 2xx・中身ありは isAwaitingConfirmationRow と classifySellerRow の pending が一致する", () => {
  const f = pendingContentRow(day(0));
  const view = rowViewOf(purchaseFromFacts(f), { method: "GET", declaredSchema: null }, NOW.getTime());
  assert.equal(view.bucket, "pending");
  assert.equal(isAwaitingConfirmationRow(view, purchaseFromFacts(f)), true);
});

test("空の 2xx は確認待ちに数えない（settlement_unknown）", () => {
  const f = pendingContentRow(day(0), { payloadNonEmpty: false });
  const p = purchaseFromFacts(f);
  const view = rowViewOf(p, { method: "GET", declaredSchema: null }, NOW.getTime());
  assert.equal(isAwaitingConfirmationRow(view, p), false);
});

test("確認待ち1件・配達なし: evidence_age とカードの全マス", () => {
  const p = purchaseFromFacts(pendingContentRow(day(1)));
  const { out } = decideWithPurchases([p]);
  const age = out.evidence_age!;
  assert.equal(age.awaiting_confirmation, 1);
  assert.equal(age.tier, "none");
  assert.match(age.text, /returned content/);
  assert.match(age.text, /awaiting confirmation on chain/);
  assert.doesNotMatch(age.text, /has returned content from this URL so far/);

  const card = verdictCardDataFromCheck(
    {
      ...out,
      canonical_url: "https://example.com/x",
      delivery: { paid_attempts: 1, delivered: 0, window_days: 30, settled_not_delivered: 0, result_unseen: 0, last_attempt_at: p.attemptedAt },
    } as unknown as CheckJson,
    "https://example.com/x",
    "https://vet402.com/api/v1/check?url=",
  );
  assert.equal(evidenceLine(card), "1 paid test in the last 30 days, 1 returned content and is awaiting confirmation on chain");
  assert.equal(deliveredCallsLabel(card), "0/1 paid calls, last 30 days, 1 awaiting confirmation");
  assert.equal(lastDeliveredLabel(card), "Awaiting confirmation on chain");
  evidenceAgeSchema.parse(age);
});

test("確認待ち2件: 複数形の文", () => {
  const ps = [purchaseFromFacts(pendingContentRow(day(1))), purchaseFromFacts(pendingContentRow(day(2)))];
  const { out } = decideWithPurchases(ps);
  assert.equal(out.evidence_age?.awaiting_confirmation, 2);
  const card = verdictCardDataFromCheck(
    {
      ...out,
      canonical_url: "https://x",
      delivery: { paid_attempts: 2, delivered: 0, window_days: 30, settled_not_delivered: 0, result_unseen: 0, last_attempt_at: day(1) },
    } as unknown as CheckJson,
    "https://x",
    "",
  );
  assert.match(evidenceLine(card), /2 returned content and are awaiting confirmation/);
});

test("確認待ち＋窓内に届いた1件: 判定は従来どおり・新しい待ちの追記", () => {
  const delivered: PurchaseInput = {
    ...purchaseFromFacts({
      ...pendingContentRow(day(5)),
      status: "settled",
      payloadNonEmpty: true,
    }),
    sellerView: { bucket: "delivered", modeKey: null, held: null, money: "moved", delivered: true },
  };
  const pending = purchaseFromFacts(pendingContentRow(day(0)));
  const before = decideWithPurchases([delivered]);
  const withPending = decideWithPurchases([pending, delivered], delivered.attemptedAt);
  assert.deepEqual(withPending.d.reason_codes, before.d.reason_codes);
  assert.equal(withPending.d.recommendation, before.d.recommendation);
  assert.match(withPending.out.evidence_age?.text ?? "", /awaiting confirmation on chain/);
});

test("HTTP 502 失敗は確認待ちに数えない", () => {
  const fail = purchaseFromFacts(pendingContentRow(day(0), { httpStatusPaid: 502, status: "settled" }));
  fail.sellerView = { bucket: "seller", modeKey: "upstream_5xx", held: null, money: "moved", delivered: false };
  const { out } = decideWithPurchases([fail]);
  assert.equal(out.evidence_age?.awaiting_confirmation, 0);
  assert.match(out.evidence_age?.text ?? "", /shows no paid test that returned content from this URL now/);
});

test("待ち無しの evidence_age は従来の awaiting 欄だけ 0", () => {
  const delivered = purchaseFromFacts({
    ...pendingContentRow(day(3)),
    status: "settled",
  });
  delivered.sellerView = { bucket: "delivered", modeKey: null, held: null, money: "moved", delivered: true };
  const { out } = decideWithPurchases([delivered], delivered.attemptedAt);
  assert.equal(out.evidence_age?.awaiting_confirmation, 0);
  assert.equal(out.evidence_age?.newest_awaiting_confirmation_at, null);
});

test("l1AwaitingConfirmationOf は l1TimelineOf と同じ件数を返す", () => {
  const ps = [purchaseFromFacts(pendingContentRow(day(1)))];
  const input = {
    purchases: ps,
    method: "GET" as const,
    declaredSchema: null,
    declaredInput: null,
    lastSignedAttemptAt: ps[0]!.attemptedAt,
    lastDeliveredAt: null,
  };
  const a = l1AwaitingConfirmationOf(input, NOW.getTime());
  const t = l1TimelineOf(input, NOW.getTime());
  assert.equal(a.in_window, t.awaiting_confirmation_in_window);
  assert.equal(a.since_last_delivery, t.awaiting_confirmation_since_last_delivery);
});

test("空の2xx pending は確認待ちに数えない（変異: payloadNonEmpty を無視すると件数が増える）", () => {
  const f = pendingContentRow(day(0), { payloadNonEmpty: false });
  const p = purchaseFromFacts(f);
  const input = {
    purchases: [p],
    method: "GET" as const,
    declaredSchema: null,
    declaredInput: null,
    lastSignedAttemptAt: p.attemptedAt,
    lastDeliveredAt: null,
  };
  assert.equal(l1AwaitingConfirmationOf(input, NOW.getTime()).in_window, 0);
});

test("変異: 失敗を待ちと数えると落ちる", () => {
  const fail = purchaseFromFacts(pendingContentRow(day(0), { httpStatusPaid: 502, status: "settled" }));
  fail.sellerView = { bucket: "seller", modeKey: "upstream_5xx", held: null, money: "moved", delivered: false };
  const input = {
    purchases: [fail],
    method: "GET" as const,
    declaredSchema: null,
    declaredInput: null,
    lastSignedAttemptAt: fail.attemptedAt,
    lastDeliveredAt: null,
  };
  assert.equal(l1AwaitingConfirmationOf(input, NOW.getTime()).in_window, 0);
});

test("変異: 待ちの時に none delivered / has returned content so far を出すと落ちる", () => {
  const basis = {
    window_days: 30,
    fresh_days: 30,
    n_counted: 0,
    n_not_counted: 1,
    n_paid_undelivered: 0,
    n_paid_undelivered_since_last_delivery: 0,
    n_paid_undelivered_seller_side_since_last_delivery: 0,
    latest_counted_delivered: null,
    last_attempt_at: day(0),
    last_signed_attempt_at: day(0),
    last_delivered_at: null,
    days_since_last_attempt: 0,
    days_since_last_delivery: null,
  };
  const age = evidenceAgeOf(basis, { reason_codes: ["l0_pass", "l1_inconclusive"] }, { in_window: 1, since_last_delivery: 1, newest_at: day(0) });
  assert.doesNotMatch(age.text, /none delivered/);
  assert.doesNotMatch(age.text, /has returned content from this URL so far/);
});

test("変異: 待ちを届いたと数える（delivered=true）と isAwaitingConfirmationRow が落ちる", () => {
  const f = pendingContentRow(day(0));
  const view = { bucket: "delivered" as const, modeKey: null, held: null, money: "moved" as const, delivered: true };
  assert.equal(isAwaitingConfirmationRow(view, purchaseFromFacts(f)), false);
});
// 応答に出る最後の配達（兄弟行・窓の外を含む）より古い確認待ちを「newer」と書かない。
test("確認待ちより新しい配達が応答に出ている時は newer と書かない", () => {
  const pending = purchaseFromFacts(pendingContentRow(day(2)));
  const { out, timeline } = decideWithPurchases([pending], day(1));
  assert.equal(out.evidence_age?.last_delivered_at, day(1));
  assert.equal(timeline.awaiting_confirmation_in_window, 1);
  assert.equal(timeline.awaiting_confirmation_since_last_delivery, 0);
  assert.doesNotMatch(out.evidence_age?.text ?? "", /newer|awaiting/);
});

test("窓の外に配達があり、確認待ちがそれより新しい時は追記する", () => {
  const pending = purchaseFromFacts(pendingContentRow(day(0)));
  const { out } = decideWithPurchases([pending], day(45));
  assert.equal(out.evidence_age?.awaiting_confirmation_since_last_delivery, 1);
  assert.match(out.evidence_age?.text ?? "", / A newer paid test returned content and is awaiting confirmation on chain\.$/);
});

test("確認待ちは届いた数・数えた数・推奨を変えない", () => {
  const { out, basis } = decideWithPurchases([purchaseFromFacts(pendingContentRow(day(0)))]);
  assert.equal(basis.n_counted, 0);
  assert.equal(basis.last_delivered_at, null);
  assert.equal(out.recommendation, "WARN");
});

test("確認待ちの欄を外しても判定と l1_basis は同じ（判定はこの欄を読まない）", () => {
  const { facts, timeline, input, d, basis } = decideWithPurchases([purchaseFromFacts(pendingContentRow(day(0)))]);
  const bare = { ...timeline };
  delete bare.awaiting_confirmation_in_window;
  delete bare.awaiting_confirmation_since_last_delivery;
  delete bare.newest_awaiting_confirmation_at;
  const options: PayerOptions = { l1Timeline: bare, l1NotCounted: l1NotCountedOf(input, NOW.getTime()), now: NOW };
  assert.deepEqual(decidePayer(facts, options), d);
  assert.deepEqual(l1BasisOf(facts, options), basis);
});

test("配達の数が読めない時も、確認待ちがあれば「No paid test shown now」と書かない", () => {
  const base = { paidAttempts: null, delivered: null, windowDays: null };
  assert.equal(deliveredCallsLabel({ ...base, awaitingConfirmation: 1 }), "1 awaiting confirmation");
  assert.equal(deliveredCallsLabel({ ...base, awaitingConfirmation: 0 }), "No paid test shown now");
});

test("前の配達より新しい確認待ちが2件なら、文もカードも2件と書く", () => {
  const { out } = decideWithPurchases(
    [purchaseFromFacts(pendingContentRow(day(0))), purchaseFromFacts(pendingContentRow(day(1)))],
    day(5),
  );
  assert.match(out.evidence_age?.text ?? "", / 2 newer paid tests returned content and are awaiting confirmation on chain\.$/);
  assert.equal(
    evidenceLine({ paidAttempts: 2, windowDays: 30, daysSinceLastDelivery: 5, evidenceTier: "fresh", awaitingConfirmation: 2, awaitingConfirmationSinceLastDelivery: 2 }),
    "2 paid tests in the last 30 days, last delivery 5 days ago (fresh). 2 newer tests are awaiting confirmation on chain",
  );
});
