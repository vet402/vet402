// 財布ごとの月の受け取り記録（GET /api/v1/after-pay/wallet）と 1 件の返金の根拠（POST /api/v1/after-pay/refund-basis）。
// ネットワークにも DB にも出さない。読み手は固定具で渡す（本物の Postgres での確かめは after-pay-wallet.pg.test.ts）。
// Run: npx tsx --test tests/after-pay-wallet.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import type { AfterPayCandidate, AfterPayDeliveryRecord, AfterPayDeps } from "@/lib/after-pay/check";
import type { PaymentProof } from "@/lib/payment-proof/handle";
import type { BazaarDeliveryField } from "@/lib/delivery/bazaar-field";
import type { OwnPurchase, RefundBasisDeps, WalletMonthDeps, WalletSettlementRow } from "@/lib/after-pay/wallet-month";

delete process.env.DATABASE_URL;
process.env.PROXY_HEADER_SOURCE = "generic";

const ROOT = path.join(import.meta.dirname, "..");
const BASE = "eip155:8453";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const PAYER = "0x1111111111111111111111111111111111111111";
const SELLER = "0x2222222222222222222222222222222222222222";
const URL_A = "https://api.example.com/a";
const NOW = new Date("2026-12-08T12:00:00Z");

function tx(n: number): string {
  return `0x${n.toString(16).padStart(64, "0")}`;
}

function row(n: number, source: string, at: string, url: string | null = URL_A): WalletSettlementRow {
  return {
    purchase_id: `${BASE}:${tx(n)}`,
    chain: BASE,
    tx_hash: tx(n),
    payee: SELLER,
    payee_id: `${BASE}:${SELLER}`,
    asset: USDC,
    amount: "10000",
    at,
    attribution: "confirmed",
    source,
    url,
    method: url ? "GET" : null,
  };
}

function own(n: number, http: number | null, body: boolean | null = true): OwnPurchase {
  return { network: BASE, tx_hash: tx(n), status: "settled", http_status_paid: http, payload_non_empty: body, attempted_at: "2026-12-03T01:00:00Z" };
}

function field(delivered: number, missed: number): BazaarDeliveryField {
  return {
    paidAttempts30d: delivered + missed,
    delivered30d: delivered,
    settledNotDelivered30d: missed,
    deliveryRateLowerBps30d: null,
    deliveryRateBand30d: "insufficient",
    lastAttemptAt30d: "2026-12-07T00:00:00Z",
    lastDeliveredAt30d: delivered > 0 ? "2026-12-07T00:00:00Z" : null,
    recordUrl: "https://vet402.com/observatory/e/00000000-0000-4000-8000-000000000001",
    network: BASE,
  };
}

function monthDeps(rows: WalletSettlementRow[], owns: OwnPurchase[], record: AfterPayDeliveryRecord | null, extra: Partial<WalletMonthDeps> = {}): WalletMonthDeps {
  return {
    settlements: async (q) => ({ rows: rows.slice(0, q.max + 1) }),
    countsOnly: async () => ({ payments: 0, days: 0 }),
    ownPurchases: async (txs) => owns.filter((o) => txs.some((t) => t.tx.toLowerCase() === o.tx_hash.toLowerCase())),
    listingRecord: async () => record,
    retention: { rawDays: 30, dailyDays: 45 },
    now: () => NOW,
    ...extra,
  };
}

const NOT_DELIVERED_CLAIM = /\bwas not delivered\b|\bdid not deliver\b|\bfailed to deliver\b|\bnot delivered\b|\bnever delivered\b/i;

test("月の一覧: 自社購入だけ届いた／届いていないを言い、他人の払いは掲載の記録が悪くても判定不能", async () => {
  const { buildWalletMonth, parseMonth } = await import("@/lib/after-pay/wallet-month");
  const range = parseMonth("2026-12", NOW);
  assert.ok(typeof range === "object");
  const rows = [
    row(1, "l1_purchase", "2026-12-05T00:00:00Z"),
    row(2, "l1_purchase", "2026-12-04T00:00:00Z"),
    row(3, "l1_purchase", "2026-12-03T00:00:00Z"),
    row(4, "chain_index", "2026-12-02T00:00:00Z"),
    row(5, "payments_api", "2026-12-01T00:00:00Z", null),
  ];
  const owns = [own(1, 200, true), own(2, 502), own(3, 202)];
  // 掲載の記録は「届けていない」だけ。それでも他人の払いを not_delivered にしない。
  const res = await buildWalletMonth(
    { wallet: PAYER, networks: [BASE], payerIds: [`${BASE}:${PAYER}`], range, limit: 100 },
    monthDeps(rows, owns, { field: field(0, 3), purchase_networks: [BASE] }),
  );
  assert.equal(res.type, "wallet_month.v1");
  assert.equal(res.month, "2026-12");
  assert.equal(res.period.from, "2026-12-01T00:00:00.000Z");
  assert.equal(res.period.to, "2027-01-01T00:00:00.000Z");
  assert.deepEqual(
    { d: res.totals.delivered, n: res.totals.not_delivered, u: res.totals.undetermined, all: res.totals.payments },
    { d: 1, n: 1, u: 3, all: 5 },
  );
  const byTx = new Map(res.payments.map((p) => [p.tx, p]));
  assert.equal(byTx.get(tx(1))!.verdict, "delivered");
  assert.equal(byTx.get(tx(2))!.verdict, "not_delivered");
  assert.equal(byTx.get(tx(2))!.verdict_detail, "http_5xx");
  assert.equal(byTx.get(tx(3))!.verdict, "undetermined");
  assert.equal(byTx.get(tx(3))!.verdict_reason, "vet402_paid_outcome_not_established");
  const ext = byTx.get(tx(4))!;
  assert.equal(ext.verdict, "undetermined");
  assert.equal(ext.verdict_reason, "vet402_did_not_see_this_response");
  assert.equal(ext.listing_record, "not_delivered");
  assert.equal(ext.evidence.receipt_url, null);
  assert.ok(ext.evidence.explorer?.includes(tx(4)));
  assert.equal(byTx.get(tx(5))!.listing_record, "not_checked");
  assert.ok(byTx.get(tx(1))!.evidence.receipt_url?.startsWith("https://vet402.com/api/v1/receipts/"));
  assert.deepEqual(res.totals.amount_by_asset, [{ network: BASE, asset: USDC, amount: "50000" }]);
  assert.equal(res.coverage.status, "complete");
  assert.equal(res.coverage.indexed_payments_only, true);
});

test("月の一覧: limit は一覧の行数だけを絞り、内訳は読んだ全行で数える。上限を越えたら truncated", async () => {
  const { buildWalletMonth, parseMonth, WALLET_MONTH_ROWS_MAX } = await import("@/lib/after-pay/wallet-month");
  const range = parseMonth("2026-12", NOW) as Exclude<ReturnType<typeof parseMonth>, string>;
  const rows = Array.from({ length: 5 }, (_, i) => row(i + 10, "chain_index", "2026-12-02T00:00:00Z"));
  const res = await buildWalletMonth({ wallet: PAYER, networks: [BASE], payerIds: [`${BASE}:${PAYER}`], range, limit: 2 }, monthDeps(rows, [], null));
  assert.equal(res.payments.length, 2);
  assert.equal(res.totals.undetermined, 5);
  assert.equal(res.totals.truncated, false);

  const many = Array.from({ length: WALLET_MONTH_ROWS_MAX + 1 }, (_, i) => row(i + 100, "chain_index", "2026-12-02T00:00:00Z"));
  const big = await buildWalletMonth(
    { wallet: PAYER, networks: [BASE], payerIds: [`${BASE}:${PAYER}`], range, limit: 1 },
    monthDeps(many, [], null),
  );
  assert.equal(big.totals.truncated, true);
  assert.equal(big.totals.rows_read, WALLET_MONTH_ROWS_MAX);
  assert.equal(big.totals.payments, WALLET_MONTH_ROWS_MAX);
  assert.equal(big.totals.undetermined, WALLET_MONTH_ROWS_MAX);
  assert.match(big.note, /more than 2000 payments/);
  assert.match(big.note, /Only the latest 2000 are read/);
  assert.doesNotMatch(res.note, /more than 2000 payments/);
});

test("自社購入の 202 は、後で結果を取りに行き届いたと確かめた行（async_result_delivered）だけ届いたにする", async () => {
  const { verdictOf } = await import("@/lib/after-pay/wallet-month");
  const fetched = { ...own(1, 202), async_result_delivered: true, async_result_fetched_at: "2026-12-08T07:00:00.000Z" };
  assert.equal(verdictOf(fetched).verdict, "delivered");
  assert.equal(verdictOf(fetched).reason, "vet402_paid_202_then_fetched_complete_result");
  assert.equal(verdictOf(fetched).result_fetched_at, "2026-12-08T07:00:00.000Z");
  assert.equal(verdictOf(fetched).detail, null);
  assert.equal(verdictOf(own(1, 200)).result_fetched_at, null);
  assert.equal(verdictOf({ ...own(1, 202), async_result_delivered: false }).verdict, "undetermined");
  assert.equal(verdictOf(own(1, 202)).verdict, "undetermined");
  // 202 以外に印が付いていても、その行の判定は変えない（isDelivered と同じ）。
  assert.equal(verdictOf({ ...own(1, 502, false), async_result_delivered: true }).verdict, "not_delivered");
});

test("月の一覧の行に source（どの経路で索引に入ったか）を出さない", async () => {
  const { buildWalletMonth, parseMonth } = await import("@/lib/after-pay/wallet-month");
  const range = parseMonth("2026-12", NOW) as Exclude<ReturnType<typeof parseMonth>, string>;
  const res = await buildWalletMonth(
    { wallet: PAYER, networks: [BASE], payerIds: [`${BASE}:${PAYER}`], range, limit: 10 },
    monthDeps([row(1, "payments_api", "2026-12-02T00:00:00Z")], [], null),
  );
  assert.equal(res.payments.length, 1);
  assert.equal("source" in res.payments[0]!, false);
  assert.equal(JSON.stringify(res).includes("payments_api"), false);
});

test("月の区切りは UTC の暦月、保存期間の外は coverage に書く", async () => {
  const { parseMonth, coverageOf } = await import("@/lib/after-pay/wallet-month");
  assert.equal(parseMonth("2026-13", NOW), "invalid");
  assert.equal(parseMonth("26-12", NOW), "invalid");
  assert.equal(parseMonth("2027-01", NOW), "future");
  const cur = parseMonth(null, NOW);
  assert.ok(typeof cur === "object" && cur.month === "2026-12");
  // 12/31 23:59 JST（= 12/31 14:59 UTC）でも UTC の 12 月。
  const lateJst = parseMonth(null, new Date("2026-12-31T14:59:00Z"));
  assert.ok(typeof lateJst === "object" && lateJst.month === "2026-12");

  const nov = parseMonth("2026-11", NOW) as Exclude<ReturnType<typeof parseMonth>, string>;
  const cNov = coverageOf(nov, NOW, 30, 45);
  assert.equal(cNov.status, "partial");
  assert.equal(cNov.tx_rows_from, "2026-11-09");
  assert.equal(cNov.counts_only_from, "2026-10-24");
  assert.equal(cNov.counts_only_to, "2026-11-08");
  assert.match(cNov.note, /Save this report each month/);
  const sep = parseMonth("2026-09", NOW) as Exclude<ReturnType<typeof parseMonth>, string>;
  assert.equal(coverageOf(sep, NOW, 30, 45).status, "not_kept");
});

test("財布と網: EVM で網を省くと索引の EVM の網の全部、非 EVM は網が要る、網と住所の形が違えば 400", async () => {
  const { parseWalletParams } = await import("@/lib/after-pay/wallet-month-handle");
  const mixed = "0xAbCdEf0000000000000000000000000000000001";
  const r = parseWalletParams(mixed, null);
  assert.ok(r.ok);
  assert.ok(r.value.payerIds.every((id) => id.endsWith(mixed.toLowerCase())));
  assert.ok(r.value.payerIds.includes(`eip155:8453:${mixed.toLowerCase()}`));
  const sol = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
  assert.deepEqual(parseWalletParams(sol, null), { ok: false, error: "network_required" });
  const solOk = parseWalletParams(sol, "solana");
  assert.ok(solOk.ok && solOk.value.payerIds[0]!.endsWith(`:${sol}`));
  assert.deepEqual(parseWalletParams(mixed, "solana"), { ok: false, error: "invalid_network" });
  assert.deepEqual(parseWalletParams("", null), { ok: false, error: "invalid_wallet" });
});

test("網を省いたときに読む EVM の網は、settlements の索引の EVM の網を全部含む", async () => {
  const { WALLET_MONTH_EVM_NETWORKS } = await import("@/lib/after-pay/wallet-month");
  const { EVM_INDEX_CHAINS } = await import("@/lib/settlements/index-evm");
  for (const c of EVM_INDEX_CHAINS) assert.ok(WALLET_MONTH_EVM_NETWORKS.includes(c.caip2), c.caip2);
});

// ---------------------------------------------------------------- 返金の根拠

function proof(n: number, status: PaymentProof["status"] = "confirmed"): PaymentProof {
  const ok = status === "confirmed";
  return {
    found: status !== "not_found",
    network: BASE,
    tx: tx(n),
    block: ok ? "67380782" : null,
    from: ok ? PAYER : null,
    to: ok ? SELLER : null,
    asset: ok ? USDC : null,
    amount: ok ? "10000" : null,
    status,
    explorer: `https://basescan.org/tx/${tx(n)}`,
    as_of: NOW.toISOString(),
  };
}

function listing(): AfterPayCandidate {
  return {
    ref: {
      endpoint_id: "e".repeat(64),
      resource_id: "r".repeat(64),
      observatory_id: "00000000-0000-4000-8000-000000000001",
      canonical_url: URL_A,
      method: "GET",
      payee_id: `${BASE}:${SELLER}`,
      catalog_status: "listed",
      first_seen: null,
      last_seen: null,
    },
    accepts: [{ network: BASE, pay_to: SELLER, asset: USDC }],
  };
}

function refundDeps(p: PaymentProof, owns: OwnPurchase[], record: AfterPayDeliveryRecord | null): RefundBasisDeps {
  const base: AfterPayDeps = {
    proof: async () => p,
    listingsByUrl: async () => [listing()],
    listingsByTx: async () => [listing()],
    listingsByPayee: async () => [listing()],
    delivery: async () => record,
    now: () => NOW,
  };
  return { ...base, ownPurchases: async (txs) => owns.filter((o) => txs.some((t) => t.tx.toLowerCase() === o.tx_hash.toLowerCase())) };
}

test("返金の根拠: 他人の払いは tx・払い先・URL・判定不能・証拠の場所を返し、届かなかったと言い切らない", async () => {
  const { buildRefundBasis } = await import("@/lib/after-pay/wallet-month");
  const res = await buildRefundBasis(
    { network: BASE, transaction: tx(7), payer: PAYER, url: URL_A, method: "GET" },
    refundDeps(proof(7), [], { field: field(0, 4), purchase_networks: [BASE] }),
  );
  assert.equal(res.type, "refund_basis.v1");
  assert.equal(res.payment.tx, tx(7));
  assert.equal(res.payment.paid_to, SELLER);
  assert.equal(res.payment.payer, PAYER);
  assert.equal(res.listing.url, URL_A);
  assert.equal(res.listing.payee_status, "match");
  assert.equal(res.this_payment.verdict, "undetermined");
  assert.equal(res.this_payment.reason, "vet402_did_not_see_this_response");
  assert.equal(res.listing_record.status, "not_delivered");
  assert.deepEqual(res.evidence.map((e) => e.kind), ["chain_transaction", "listing_delivery_record"]);
  assert.ok(!res.grounds.includes("vet402_saw_no_body_for_this_payment"));
  assert.match(res.statement, /vet402 cannot say whether it was delivered/);
  assert.doesNotMatch(res.statement, NOT_DELIVERED_CLAIM);
  assert.doesNotMatch(res.statement, /came back without a usable response\. Please refund this payment\./);
  // 掲載の記録からの頼みは「もしあなたの回も」の条件つきのまま（after-pay と同じ）。
  assert.match(res.statement, /If my paid request also came back without one/);
});

test("返金の根拠: vet402 自身の払いで本文を見なかった回だけ not_delivered と根拠と受領証の場所", async () => {
  const { buildRefundBasis } = await import("@/lib/after-pay/wallet-month");
  const res = await buildRefundBasis(
    { network: BASE, transaction: tx(8), payer: null, url: URL_A, method: "GET" },
    refundDeps(proof(8), [own(8, 200, false)], { field: field(2, 1), purchase_networks: [BASE] }),
  );
  assert.equal(res.this_payment.verdict, "not_delivered");
  assert.equal(res.this_payment.detail, "empty_2xx");
  assert.ok(res.grounds.includes("vet402_saw_no_body_for_this_payment"));
  assert.ok(res.evidence.some((e) => e.kind === "vet402_purchase_receipt" && e.url.endsWith(encodeURIComponent(`${BASE}:${tx(8)}`))));
  assert.match(res.statement, /That is what vet402 observed at that time/);

  const pending = await buildRefundBasis(
    { network: BASE, transaction: tx(9), payer: null, url: URL_A, method: "GET" },
    refundDeps(proof(9), [own(9, 202)], null),
  );
  assert.equal(pending.this_payment.verdict, "undetermined");
  assert.equal(pending.this_payment.detail, "http_202");
  assert.doesNotMatch(pending.statement, NOT_DELIVERED_CLAIM);
});

test("返金の根拠: 202 の後に結果を取りに行って届いた自社購入は、202 の時刻と取りに行った時刻をそのまま書く", async () => {
  const { buildRefundBasis } = await import("@/lib/after-pay/wallet-month");
  const fetched = { ...own(12, 202), async_result_delivered: true, async_result_fetched_at: "2026-12-08T07:00:00.000Z" };
  const res = await buildRefundBasis(
    { network: BASE, transaction: tx(12), payer: null, url: URL_A, method: "GET" },
    refundDeps(proof(12), [fetched], null),
  );
  assert.equal(res.this_payment.verdict, "delivered");
  assert.equal(res.this_payment.result_fetched_at, "2026-12-08T07:00:00.000Z");
  assert.match(
    res.statement,
    /The paid request answered 202 Accepted at 2026-12-03T01:00:00Z, and vet402 later fetched the result URL and found the job complete with a result beyond status words at 2026-12-08T07:00:00.000Z\./,
  );
  assert.doesNotMatch(res.statement, /non-empty 2xx/);
  assert.ok(!res.grounds.includes("vet402_saw_no_body_for_this_payment"));
});

test("返金の根拠: チェーンに無い tx は自社購入を引かず、判定不能", async () => {
  const { buildRefundBasis } = await import("@/lib/after-pay/wallet-month");
  let asked = 0;
  const deps = refundDeps(proof(10, "not_found"), [own(10, 200)], null);
  const res = await buildRefundBasis(
    { network: BASE, transaction: tx(10), payer: null, url: null, method: null },
    { ...deps, ownPurchases: async (t) => (asked++, deps.ownPurchases(t)) },
  );
  assert.equal(asked, 0);
  assert.equal(res.this_payment.verdict, "undetermined");
  assert.deepEqual(res.grounds, ["payment_not_found"]);
});

// ---------------------------------------------------------------- HTTP

let ipSeq = 0;
function freshIp(): string {
  ipSeq++;
  return `198.51.100.${ipSeq}`;
}

test("HTTP: GET wallet は 200、誤りは 400、DB が無ければ 503", async () => {
  const { handleWalletMonth } = await import("@/lib/after-pay/wallet-month-handle");
  const deps = monthDeps([row(1, "chain_index", "2026-12-02T00:00:00Z")], [], null);
  const get = (qs: string, d: WalletMonthDeps | null = deps) =>
    handleWalletMonth(new NextRequest(`https://vet402.com/api/v1/after-pay/wallet?${qs}`, { headers: { "x-forwarded-for": freshIp() } }), () => d);
  const ok = await get(`wallet=${PAYER}&month=2026-12&network=eip155:8453`);
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.type, "wallet_month.v1");
  assert.equal(body.totals.undetermined, 1);
  assert.equal(ok.headers.get("cache-control"), "no-store");
  for (const [qs, code] of [
    [`wallet=nope`, "network_required"],
    [`wallet=${PAYER}&month=2026-1`, "invalid_month"],
    [`wallet=${PAYER}&month=2099-01`, "future_month"],
    [`wallet=${PAYER}&limit=0`, "invalid_limit"],
    [`wallet=${PAYER}&limit=501`, "invalid_limit"],
    [`wallet=${PAYER}&network=solana`, "invalid_network"],
  ] as const) {
    const r = await get(qs);
    assert.equal(r.status, 400, qs);
    assert.equal((await r.json()).error, code, qs);
  }
  const unknown = await get(`wallet=${PAYER}&foo=1`);
  assert.equal(unknown.status, 400);
  assert.equal((await unknown.json()).error, "invalid_query");
  const down = await get(`wallet=${PAYER}`, null);
  assert.equal(down.status, 503);
});

test("HTTP: POST refund-basis は after-pay と同じ本文を受け、200・400", async () => {
  const { handleRefundBasis } = await import("@/lib/after-pay/wallet-month-handle");
  const deps = refundDeps(proof(11), [], null);
  const post = (body: unknown) =>
    handleRefundBasis(
      new NextRequest("https://vet402.com/api/v1/after-pay/refund-basis", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": freshIp() },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
      () => deps,
    );
  const ok = await post({ network: BASE, transaction: tx(11), url: URL_A });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).type, "refund_basis.v1");
  assert.equal((await post("{bad")).status, 400);
  const badUrl = await post({ network: BASE, transaction: tx(11), url: "http://x.example/a" });
  assert.equal((await badUrl.json()).error, "invalid_url");
});

test("HTTP: refund-basis も、形の違う取引にはその網の形と例を答える", async () => {
  const { handleRefundBasis } = await import("@/lib/after-pay/wallet-month-handle");
  const { settlementTxMessage } = await import("@/lib/payment-proof/chain");
  const deps = { ...refundDeps(proof(11), [], null), proof: async () => { throw new Error("invalid_transaction"); } };
  for (const transaction of ["0x12", "a".repeat(200)]) {
    const res = await handleRefundBasis(
      new NextRequest("https://vet402.com/api/v1/after-pay/refund-basis", {
        method: "POST",
        headers: { "x-forwarded-for": freshIp() },
        body: JSON.stringify({ network: BASE, transaction }),
      }),
      () => deps,
    );
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "invalid_transaction");
    assert.equal(body.message, settlementTxMessage(BASE));
  }
});

test("新しい src のファイルに支払いのペイロードと 402 の本文の列名が無い", () => {
  const files = [
    "src/lib/after-pay/wallet-month.ts",
    "src/lib/after-pay/wallet-month-deps.ts",
    "src/lib/after-pay/wallet-month-handle.ts",
    "src/app/api/v1/after-pay/wallet/route.ts",
    "src/app/api/v1/after-pay/refund-basis/route.ts",
  ];
  const forbidden = ["challenge", "402"].join("_");
  const forbidden2 = ["payment", "payload"].join("_");
  for (const f of files) {
    const s = fs.readFileSync(path.join(ROOT, f), "utf8");
    assert.equal(s.includes(forbidden), false, f);
    assert.equal(s.includes(forbidden2), false, f);
  }
});

test("openapi に wallet と refund-basis の節がある", () => {
  const o = fs.readFileSync(path.join(ROOT, "docs/openapi.yaml"), "utf8");
  assert.ok(o.includes("/api/v1/after-pay/wallet:"));
  assert.ok(o.includes("/api/v1/after-pay/refund-basis:"));
});
