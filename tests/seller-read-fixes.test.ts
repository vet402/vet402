// 402 の読み取り・配達の件数・画面の文・受取先の比較を固定する（DATABASE_URL なし）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  BODY_OVER_CAP_REASON,
  BODY_READ_ERROR_REASON,
  L0_BODY_CAP_BYTES,
  probeEndpoint,
  type ProbeTarget,
} from "@/lib/observatory/l0-probe";
import { REASON_CODES } from "@/lib/decision/reason-codes";
import { verdictNextStep } from "@/lib/decision/verdict-next-step";
import { offeredPayToFromProbeMeta } from "@/lib/decision/payto-change";
import { buildAfterPay } from "@/lib/after-pay/check";

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PAY_TO = "0x66D7C2F952362BFB24FD7F02a9beC9c754ea83bC";
const BASE = "eip155:8453";
const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const XLM = "stellar:pubnet";

function l0Target(overrides: Partial<ProbeTarget> = {}): ProbeTarget {
  return {
    resourceUrl: "https://api.seller.example/x402/pep-check",
    method: "GET",
    payTo: PAY_TO.toLowerCase(),
    network: "base",
    priceAmount: null,
    priceAsset: USDC,
    source: "cdp_bazaar",
    ...overrides,
  };
}

function v1Body(minBytes: number, acceptOverrides: Record<string, unknown> = {}): string {
  const accept = {
    scheme: "exact",
    network: "base",
    maxAmountRequired: "54000",
    resource: "https://api.seller.example/x402/pep-check",
    description: "Screens an individual against a PEP database.",
    mimeType: "application/json",
    payTo: PAY_TO,
    maxTimeoutSeconds: 300,
    asset: USDC,
    outputSchema: { input: { type: "http", method: "GET", queryParams: {} }, output: { type: "object", properties: {} as Record<string, unknown> } },
    extra: { name: "USD Coin", version: "2" },
    ...acceptOverrides,
  };
  const body = {
    x402Version: 1,
    error: "Payment required.",
    resource: { url: accept.resource, description: "x", mimeType: "application/json" },
    accepts: [accept],
  };
  let i = 0;
  while (Buffer.byteLength(JSON.stringify(body)) < minBytes) {
    (accept.outputSchema.output.properties as Record<string, unknown>)[`f_${i++}`] = { type: "string" };
  }
  return JSON.stringify(body);
}

const respond =
  (status: number, body: string, headers: Record<string, string> = {}) =>
  async () =>
    new Response(body, { status, headers: { "content-type": "application/json", ...headers } });

function failingBody(prefix: string, err: Error): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(prefix));
      controller.error(err);
    },
  });
  return new Response(stream, { status: 402, headers: { "content-type": "application/json" } });
}

test("表1: 402・ヘッダ無し・本文読み取り中断 → unverified body_read_error", async () => {
  const r = await probeEndpoint(l0Target(), {
    fetchImpl: async () => failingBody('{"x402Version":1,"accepts":[', new Error("socket hang up")),
  });
  assert.equal(r.verdict, "unverified");
  assert.equal(r.failReason, BODY_READ_ERROR_REASON);
});

test("表2: 402・正しい PAYMENT-REQUIRED ・本文上限超え → pass（変わらない）", async () => {
  const header = Buffer.from(
    JSON.stringify({
      x402Version: 2,
      accepts: [{ scheme: "exact", network: "eip155:8453", amount: "54000", asset: USDC, payTo: PAY_TO }],
    }),
  ).toString("base64");
  const r = await probeEndpoint(l0Target(), {
    fetchImpl: respond(402, "y".repeat(L0_BODY_CAP_BYTES + 10), { "payment-required": header }),
  });
  assert.equal(r.verdict, "pass");
});

test("表3: 402・本文読み切れ・条件なし → fail accepts_invalid（変わらない）", async () => {
  const body = v1Body(500, { payTo: undefined, asset: undefined });
  const r = await probeEndpoint(l0Target(), { fetchImpl: respond(402, body) });
  assert.equal(r.verdict, "fail");
  assert.equal(r.failReason, "accepts_invalid");
});

test("表4: MPP・challenge はヘッダ・本文だけ切れ → pass（変わらない）", async () => {
  const USDC_E = "0x20c000000000000000000000b9537d11c60e8b50";
  const request = Buffer.from(
    JSON.stringify({
      amount: "25000",
      currency: USDC_E,
      methodDetails: { chainId: 4217, feePayer: true },
      recipient: "0xca4e835F803cB0b7C428222B3A3B98518d4779Fe",
    }),
  ).toString("base64url");
  const auth =
    `Payment id="p-1", realm="fal.mpp.tempo.xyz", method="tempo", intent="charge", request="${request}", ` +
    `description="x", expires="2099-01-01T00:00:00.000Z"`;
  const body = "z".repeat(L0_BODY_CAP_BYTES + 500);
  const r = await probeEndpoint(
    {
      resourceUrl: "https://fal.mpp.tempo.xyz/fal-ai/flux/dev",
      method: "POST",
      payTo: null,
      network: "eip155:4217",
      priceAmount: "25000",
      priceAsset: USDC_E,
      source: "mpp_directory",
    },
    { fetchImpl: respond(402, body, { "www-authenticate": auth }) },
  );
  assert.equal(r.verdict, "pass");
  assert.equal(r.dialect, "mpp");
});

test("表5: after-pay・Base/Stellar・Base 払い → paid_chain と行の件数", async () => {
  const url = "https://multi.example/api";
  const baseRow = {
    endpoint_id: "ep-base",
    url,
    method: "GET",
    network: BASE,
    paid_attempts_30d: 3,
    delivered_30d: 2,
    settled_not_delivered_30d: 1,
    record_url: "https://vet402.com/observatory/e/ep-base",
  };
  const out = await buildAfterPay(
    { network: BASE, transaction: "0x" + "ab".repeat(32), url, method: "GET", payer: null },
    {
      proof: async () => ({
        found: true,
        status: "confirmed",
        network: BASE,
        tx: "0x" + "ab".repeat(32),
        block: "1",
        from: "0x" + "11".repeat(20),
        to: PAY_TO,
        asset: USDC,
        amount: "1000",
        explorer: null,
      }),
      listingsByUrl: async () => [
        {
          ref: { canonical_url: url, method: "GET", observatory_id: "ep-base", catalog_status: "listed" },
          network: BASE,
          pay_to: PAY_TO,
          asset: USDC,
          accepts: [{ network: BASE, pay_to: PAY_TO, asset: USDC }],
        },
      ],
      listingsByTx: async () => [],
      listingsByPayee: async () => [],
      delivery: async () => ({
        field: {
          paidAttempts30d: baseRow.paid_attempts_30d,
          delivered30d: baseRow.delivered_30d,
          settledNotDelivered30d: baseRow.settled_not_delivered_30d,
          deliveryRateBand30d: null,
          lastDeliveredAt30d: null,
          recordUrl: baseRow.record_url,
          network: BASE,
        },
        purchase_networks: [BASE, XLM],
      }),
    } as never,
  );
  assert.equal(out.delivery.counts_scope, "paid_chain");
  assert.deepEqual(out.delivery.purchase_networks, [BASE]);
  assert.equal(out.delivery.paid_attempts_30d, 3);
  assert.match(out.refund_basis.summary!, /^Delivery record on eip155:8453: /m);
});

test("表6: after-pay・1鎖だけ → paid_chain（変わらない）", async () => {
  const out = await buildAfterPay(
    { network: BASE, transaction: "0x" + "cd".repeat(32), url: "https://one.example/a", method: "GET", payer: null },
    {
      proof: async () => ({
        found: true,
        status: "confirmed",
        network: BASE,
        tx: "0x" + "cd".repeat(32),
        block: "1",
        from: "0x" + "22".repeat(20),
        to: PAY_TO,
        asset: USDC,
        amount: "1000",
        explorer: null,
      }),
      listingsByUrl: async () => [
        {
          ref: { canonical_url: "https://one.example/a", method: "GET", observatory_id: "e1", catalog_status: "listed" },
          network: BASE,
          pay_to: PAY_TO,
          asset: USDC,
          accepts: [{ network: BASE, pay_to: PAY_TO, asset: USDC }],
        },
      ],
      listingsByTx: async () => [],
      listingsByPayee: async () => [],
      delivery: async () => ({
        field: {
          paidAttempts30d: 1,
          delivered30d: 1,
          settledNotDelivered30d: 0,
          deliveryRateBand30d: null,
          lastDeliveredAt30d: null,
          recordUrl: "https://vet402.com/observatory/e/e1",
          network: BASE,
        },
        purchase_networks: [BASE],
      }),
    } as never,
  );
  assert.equal(out.delivery.counts_scope, "paid_chain");
});

test("表7: ホーム WARN・l1_latest_failed → 払わない（MCP と同文）", () => {
  assert.equal(
    verdictNextStep("WARN", ["l1_latest_failed"]),
    "The latest paid call to this seller failed. Do not pay until a newer delivery is on record.",
  );
});

test("表8: ホーム WARN・理由なし → 払わずに人へ", () => {
  assert.match(verdictNextStep("WARN", []), /Hold the payment until a person decides/);
});

test("WARN の次の手は、どの理由でも入口の案内と同じ: 払わずに待つ", () => {
  const warn = REASON_CODES.filter((r) => r.role === "payer" && r.effect === "WARN");
  assert.ok(warn.length > 5);
  for (const codes of [[], ...warn.map((r) => [r.code]), warn.map((r) => r.code)]) {
    const next = verdictNextStep("WARN", codes);
    assert.match(next, /Hold the payment until a person decides|Do not pay until/, codes.join());
    assert.doesNotMatch(next, /own ceiling|own policy|own limit/i, codes.join());
  }
  for (const r of warn) assert.doesNotMatch(r.forPayer, /pay under your own/i, r.code);
});

test("表9: /check の判定読めない文は購入表を示さない", () => {
  const card = readFileSync("src/components/site/verdict/SellerVerdictCard.tsx", "utf8");
  assert.match(card, /showPurchaseTableBelow/);
  assert.match(readFileSync("src/app/check/page.tsx", "utf8"), /showPurchaseTableBelow=\{false\}/);
  assert.match(card, /Reload this page, or open the same answer at/);
  assert.doesNotMatch(card, /Reload this page[\s\S]*purchase record below/);
});

test("表10: sellers / 記録頁は購入表ありの文を残す", () => {
  const card = readFileSync("src/components/site/verdict/SellerVerdictCard.tsx", "utf8");
  assert.match(card, /purchase record below is complete/);
  assert.doesNotMatch(readFileSync("src/app/sellers/[host]/page.tsx", "utf8"), /showPurchaseTableBelow=\{false\}/);
});

test("表11: Solana 受取先の大小だけ違う → metadata_mismatch", async () => {
  const solPay = "12Ec2cJmfR1C9uwejzxcuMhUgEC7wDrLgm1wBvvR5w9E";
  const body = JSON.stringify({
    x402Version: 1,
    accepts: [{ scheme: "exact", network: "solana", maxAmountRequired: "1000", payTo: solPay.toLowerCase(), asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }],
  });
  const r = await probeEndpoint(
    l0Target({ network: "solana", payTo: solPay, priceAsset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }),
    { fetchImpl: respond(402, body) },
  );
  assert.equal(r.metadataConsistent, false);
  assert.equal(r.failReason, "metadata_mismatch");
});

test("表12: EVM 受取先の大小だけ違う → 一致", async () => {
  const body = JSON.stringify({
    x402Version: 1,
    accepts: [{ scheme: "exact", network: "base", maxAmountRequired: "54000", payTo: PAY_TO, asset: USDC }],
  });
  const r = await probeEndpoint(l0Target({ payTo: PAY_TO.toUpperCase() }), { fetchImpl: respond(402, body) });
  assert.equal(r.verdict, "pass");
});

test("表13: 掲載鎖が 402 に無いとき offered[0] に落とさない", () => {
  const meta = {
    offered: [
      { amount: "1", asset: USDC, network: BASE, payTo: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
    ],
  };
  assert.equal(offeredPayToFromProbeMeta(meta, SOL), null);
});

test("PasteCheck は verdictNextStep に reason_codes を渡す", () => {
  assert.match(readFileSync("src/components/site/home/PasteCheck.tsx", "utf8"), /verdictNextStep\(verdict, check\.reason_codes, check\.verified_terms\)/);
});

test("上限ちょうどの ASCII（JSON でない）は fail のまま", async () => {
  const r = await probeEndpoint(l0Target(), {
    fetchImpl: respond(402, "x".repeat(L0_BODY_CAP_BYTES)),
  });
  assert.equal(r.verdict, "fail");
});

test("上限ちょうどで末尾が UTF-8 の途中なら unverified body_over_cap のまま", async () => {
  const bytes = Buffer.alloc(L0_BODY_CAP_BYTES, 0x61);
  bytes[bytes.length - 1] = 0xe2;
  const r = await probeEndpoint(l0Target(), {
    fetchImpl: async () =>
      new Response(bytes, {
        status: 402,
        headers: { "content-type": "application/json" },
      }),
  });
  assert.equal(r.verdict, "unverified");
  assert.equal(r.failReason, BODY_OVER_CAP_REASON);
});

test("402・ヘッダ無し・本文が上限を超える → unverified body_over_cap", async () => {
  const r = await probeEndpoint(l0Target(), {
    fetchImpl: respond(402, "y".repeat(L0_BODY_CAP_BYTES + 10)),
  });
  assert.equal(r.verdict, "unverified");
  assert.equal(r.failReason, BODY_OVER_CAP_REASON);
});
