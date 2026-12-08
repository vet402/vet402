// ============================================================
// 202 Accepted と「支払い付きの要求に HTTP の答えが無い」行を、売り手の未配達に数えない（2026-12-08）。
// 本番の読み取り: 直近 30 日に l1_paid_not_delivered だけで WARN の 32 掲載は、最後の配達より後の未配達が全部この形だった。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { asyncResultUrlOf, isUnwatchedPaidAnswer } from "@/lib/observatory/delivery";
import {
  l1CountsOf,
  l1NotCountedOf,
  l1SettledNotDeliveredCount,
  l1TimelineOf,
  type PurchaseInput,
  type SellerFactsInput,
} from "@/lib/decision/seller-facts";

const decl = { declaredSchema: null, method: "GET", declaredInput: null };
const NOW = Date.parse("2026-12-08T12:00:00Z");

function row(o: Partial<PurchaseInput> & Pick<PurchaseInput, "status" | "attemptedAt">): PurchaseInput {
  return {
    attemptedAt: o.attemptedAt,
    status: o.status,
    latencyMs: null,
    httpStatusPaid: o.httpStatusPaid === undefined ? 500 : o.httpStatusPaid,
    payloadNonEmpty: o.payloadNonEmpty ?? null,
    l2Schema: null,
    txHash: o.txHash === undefined ? "0x" + "ab".repeat(32) : o.txHash,
    network: "eip155:8453",
    sellerView: o.sellerView ?? null,
    requestMeta: o.requestMeta ?? null,
  };
}

const delivered = row({
  attemptedAt: "2026-12-01T00:00:00Z",
  status: "settled",
  httpStatusPaid: 200,
  payloadNonEmpty: true,
});

function input(...purchases: PurchaseInput[]): Pick<SellerFactsInput, "purchases" | "declaredSchema" | "method" | "declaredInput"> {
  return { purchases, ...decl };
}

test("isUnwatchedPaidAnswer: null and 202 only", () => {
  assert.equal(isUnwatchedPaidAnswer(null), true);
  assert.equal(isUnwatchedPaidAnswer(undefined), true);
  assert.equal(isUnwatchedPaidAnswer(202), true);
  for (const c of [200, 204, 400, 408, 500, 504]) assert.equal(isUnwatchedPaidAnswer(c), false, String(c));
});

test("202 with a job URL: the URL is found, and the row is not paid-undelivered", () => {
  const body = JSON.stringify({ job_id: "j1", status: "processing", poll_url: "https://api.seller.example/v1/result/j1" });
  assert.equal(asyncResultUrlOf(body, "https://api.seller.example/v1/run"), "https://api.seller.example/v1/result/j1");
  // 相対パスは掲載の URL を基準に解決する。
  assert.equal(
    asyncResultUrlOf('{"id":"x","statusUrl":"/services/jobs/x"}', "https://www.seller.example/services/audit"),
    "https://www.seller.example/services/jobs/x",
  );
  // 500 文字で切れた本文でも鍵を拾う。
  assert.equal(
    asyncResultUrlOf('{"status":"queued","status_url":"https://a.example/s/1","price":"0.0', "https://a.example/run"),
    "https://a.example/s/1",
  );

  const accepted = row({
    attemptedAt: "2026-12-05T00:00:00Z",
    status: "settled",
    httpStatusPaid: 202,
    payloadNonEmpty: true,
    requestMeta: { bodyHead: body },
  });
  const inp = input(accepted, delivered);
  const t = l1TimelineOf(inp, NOW);
  assert.equal(t.n_paid_undelivered_since_delivery, 0);
  assert.equal(t.n_paid_undelivered, 0);
  assert.equal(l1SettledNotDeliveredCount(inp, NOW), 0);
  assert.equal(l1CountsOf(inp.purchases, decl, NOW).settled_not_delivered, 0);
  // 行は消さない: 数えない理由（unproven）に残る。
  assert.equal(l1NotCountedOf(inp, NOW).by.unproven, 1);
});

test("202 without a job URL: no URL, and the row is not paid-undelivered either", () => {
  assert.equal(asyncResultUrlOf('{"status":"settlement_pending","message":"retry later"}', "https://b.example/run"), null);
  // 他のホスト・http・認証情報つきは返さない。
  assert.equal(asyncResultUrlOf('{"poll_url":"https://evil.example/x"}', "https://b.example/run"), null);
  assert.equal(asyncResultUrlOf('{"poll_url":"http://b.example/x"}', "https://b.example/run"), null);
  assert.equal(asyncResultUrlOf('{"poll_url":"https://u:p@b.example/x"}', "https://b.example/run"), null);
  assert.equal(asyncResultUrlOf(null, "https://b.example/run"), null);

  const accepted = row({
    attemptedAt: "2026-12-05T00:00:00Z",
    status: "settled",
    httpStatusPaid: 202,
    payloadNonEmpty: true,
    requestMeta: { bodyHead: '{"status":"settlement_pending"}' },
  });
  const inp = input(accepted);
  const t = l1TimelineOf(inp, NOW);
  assert.equal(t.n_paid_undelivered_since_delivery, 0);
  assert.equal(l1SettledNotDeliveredCount(inp, NOW), 0);
  assert.equal(l1NotCountedOf(inp, NOW).total, 1);
});

test("timeout: a settled row with no HTTP answer is vet402's wait limit, not a seller failure", () => {
  const timedOut = row({
    attemptedAt: "2026-12-05T00:00:00Z",
    status: "settled",
    httpStatusPaid: null,
    payloadNonEmpty: null,
    requestMeta: { paidTimeoutMs: 20_000 },
  });
  const inp = input(timedOut, delivered);
  const t = l1TimelineOf(inp, NOW);
  assert.equal(t.n_paid_undelivered_since_delivery, 0);
  assert.equal(t.n_paid_undelivered_seller_side_since_delivery, 0);
  assert.equal(l1SettledNotDeliveredCount(inp, NOW), 0);
  assert.equal(l1NotCountedOf(inp, NOW).by.unproven, 1);
});

test("still counted: a seller-side no-answer row, an empty 2xx and a 5xx after payment", () => {
  const sellerSide = row({
    attemptedAt: "2026-12-06T00:00:00Z",
    status: "settled",
    httpStatusPaid: null,
    sellerView: { bucket: "seller", modeKey: "no_response_paid", held: null, money: "moved", delivered: false },
  });
  const empty2xx = row({ attemptedAt: "2026-12-05T00:00:00Z", status: "settled", httpStatusPaid: 200, payloadNonEmpty: false });
  const fivexx = row({
    attemptedAt: "2026-12-04T00:00:00Z",
    status: "settled",
    httpStatusPaid: 500,
    sellerView: { bucket: "unsorted", modeKey: "funds_unproven", held: null, money: "moved", delivered: false },
  });
  const inp = input(sellerSide, empty2xx, fivexx, delivered);
  const t = l1TimelineOf(inp, NOW);
  assert.equal(t.n_paid_undelivered_since_delivery, 3);
  assert.equal(t.n_paid_undelivered_seller_side_since_delivery, 1);
  assert.equal(l1SettledNotDeliveredCount(inp, NOW), 3);
});
