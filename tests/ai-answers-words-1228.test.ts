// 答えの中の語の意味: 件数の単数と複数、件数が何を数えた物か、写さなかった見本、diagnose の 2 つの提示、kys の語（2026-12-28・台帳 83・84）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAfterPay, type AfterPayDeps, type PaymentRead } from "@/lib/after-pay/check";
import { judgeChallenge } from "@/lib/diagnose/diagnose";
import { callWithFromDeclaration } from "@/lib/find/call-with";
import { WITHHELD_WHY } from "@/lib/find/declared-call";
import { buildKysResponse, KYS_DISCLAIMER } from "@/lib/kys/build-response";
import { sellerRecordSha256 } from "@/lib/kys/canonical";
import type { KysSellerRecord } from "@/lib/kys/reader";
import { SELLER_EXPORT_OUTCOMES } from "@/lib/sellers/export";

const BASE = "eip155:8453";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const URL_A = "https://seller.example/v1/x";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

async function afterPay(o: { listings: number; payTos: number; to: string; attempts: number; missed?: number; scope?: "all" }) {
  const accepts = Array.from({ length: o.payTos }, (_, i) => ({ network: BASE, pay_to: addr(i + 1), asset: USDC }));
  const rows = Array.from({ length: o.listings }, (_, i) => ({
    ref: { endpoint_id: "e", resource_id: "r", observatory_id: id(i + 1), canonical_url: URL_A, method: "GET", payee_id: null, catalog_status: "listed" as const, first_seen: null, last_seen: null },
    accepts: i === 0 ? accepts : accepts.slice(0, 1),
  }));
  const network = o.scope === "all" ? null : BASE;
  const deps = {
    now: () => new Date("2026-12-28T00:00:00.000Z"),
    proof: async () => ({ found: true, network: BASE, tx: `0x${"ab".repeat(32)}`, status: "confirmed", block: "1", from: addr(99), to: o.to, asset: USDC, amount: "7000", ambiguous: false, payer_found: null, assets_read: ["USDC"], explorer: null, as_of: "2026-12-28T00:00:00.000Z" }) as never as PaymentRead,
    listingsByUrl: async () => rows, listingsByTx: async () => [], listingsByPayee: async () => [], pastPayees: async () => [],
    delivery: async () => ({ field: { paidAttempts30d: o.attempts, delivered30d: o.attempts - (o.missed ?? 0), settledNotDelivered30d: o.missed ?? 0, deliveryRateLowerBps30d: null, deliveryRateBand30d: "insufficient", lastAttemptAt30d: null, lastDeliveredAt30d: null, recordUrl: "https://vet402.com/observatory/e/x", network }, purchase_networks: [BASE] }),
  } as never as AfterPayDeps;
  return buildAfterPay({ network: BASE, transaction: `0x${"ab".repeat(32)}`, payer: null, url: URL_A, method: "GET" }, deps);
}

test("返金の根拠の文: 1 件は単数、ほかは複数", async () => {
  for (const attempts of [1, 2, 12]) {
    for (const [listings, payTos] of [[1, 1], [2, 1], [2, 3], [1, 2]] as const) {
      for (const to of [addr(1), addr(77)]) {
        const text = (await afterPay({ listings, payTos, to, attempts, missed: 1 })).refund_basis.summary!;
        assert.doesNotMatch(text, /\b1 (?:paid requests|payTo entries|listing rows)\b|\b(?:[02-9]|\d\d+) (?:paid request|payTo entry|listing row)\b/, text);
        assert.match(text, new RegExp(`vet402 made ${attempts} paid request${attempts === 1 ? "" : "s"} to this listing itself`));
        assert.match(text, new RegExp(`across ${listings} listing row${listings === 1 ? "" : "s"}\\b`));
        assert.match(text, to === addr(1) ? (payTos === 1 ? /is the one payTo the vet402 catalog lists/ : new RegExp(`is one of the ${payTos} payTo entries the`)) : payTos === 1 ? /lists 1 payTo entry for .*\. It is not / : new RegExp(`lists ${payTos} payTo entries for .*\\. None of them is `));
      }
    }
  }
});

test("payee の先頭で、3 つの件数が何を数えた物かを言う。払った購入の主語は vet402", async () => {
  const { payee } = await afterPay({ listings: 1, payTos: 1, to: addr(1), attempts: 1 });
  assert.equal(Object.keys(payee)[0], "about");
  for (const re of [/listings_checked counts catalog rows/, /declared_pay_tos_total counts the recipients those rows name/, /past_payments are purchases vet402 made with its own money/]) assert.match(payee.about, re);
});

test("写さなかった見本には、理由の種類を付ける。伏せた物が無い時は言わない", () => {
  const listing = { url: "https://a.example/x", method: "GET" };
  const ask = (props: object, required: string[]) => callWithFromDeclaration(listing, { declaredSchema: { type: "object", properties: { input: { type: "object", properties: { type: { const: "http" }, method: { enum: ["GET"] }, queryParams: { type: "object", properties: props, required } } } } }, declaredInput: null })!;
  const secret = ask({ api_key: { type: "string", example: "sk-live-0123456789abcdef" } }, ["api_key"]);
  assert.equal(secret.declared!.required[0]!.example_withheld, true);
  assert.ok(secret.reason!.endsWith(WITHHELD_WHY), secret.reason!);
  assert.doesNotMatch(JSON.stringify(secret), /sk-live/);
  const plain = ask({ city: { type: "string" } }, ["city"]);
  assert.match(plain.reason!, /^values_needed\./);
  assert.doesNotMatch(plain.reason!, /withheld/i);
});

test("diagnose: 2 つの提示の違いの説明を、提示より先に置く", () => {
  const offer = (network: string, asset: string, amount: string) => ({ scheme: "exact", network, asset, amount, payTo: addr(5), maxTimeoutSeconds: 60, resource: URL_A, extra: { name: "USD Coin", version: "2" } });
  const body = { x402Version: 2, resource: { url: URL_A }, accepts: [offer("eip155:137", "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", "5000"), offer(BASE, USDC, "7000")] };
  const out = judgeChallenge({ requestedUrl: URL_A, method: "GET", httpStatus: 402, headers: new Headers({ "payment-required": Buffer.from(JSON.stringify(body)).toString("base64") }), bodyText: JSON.stringify(body), now: new Date(0), catalog: null });
  const keys = Object.keys(out);
  assert.ok(keys.indexOf("accept_note") < keys.indexOf("recommended_accept") && keys.indexOf("recommended_accept") < keys.indexOf("quoted_accept"));
  assert.match(out.accept_note!, /recommended_accept is the cheapest one here that passes these checks: 0\.007 USDC on Base\. quoted_accept shows a price vet402 can read: 0\.005 USDC on Polygon\. vet402 reads that offer and does not purchase it\./);
});

test("kys: 語の意味は disclaimer が言い、record_sha256 は変わらない", async () => {
  const record = { host: "a.example", outcomes: Object.fromEntries(SELLER_EXPORT_OUTCOMES.map((o) => [o, 0])), corrections: 0, as_of: "2026-12-28T00:00:00Z" } as never as KysSellerRecord;
  const out = await buildKysResponse(record);
  assert.equal(out.record_sha256, sellerRecordSha256({ ...record }));
  const { record_sha256, disclaimer, ...rest } = out as unknown as Record<string, unknown>;
  assert.ok(record_sha256);
  assert.deepEqual(rest, record);
  assert.equal(disclaimer, KYS_DISCLAIMER);
  for (const re of [/^This document is a read of public records/, /unsorted is a result vet402 cannot place on the seller's side or its own/, /not_tried has no purchase on Base/, /corrections counts entries where vet402 corrected its own records, and is no mark against the seller\.$/]) assert.match(KYS_DISCLAIMER, re);
});
