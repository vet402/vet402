// 売り手に頼まれた測り直しで送った有料の要求を組み立て直す（src/lib/observatory/request-as-sent.ts・2026-12-08）。
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import assert from "node:assert/strict";
import { declaredRequestBodyFromDoc, declaredRequestUrlFromDoc } from "@/lib/observatory/declared-input-rules";
import {
  buildRequestAsSent,
  clientDefaultHeaders,
  keyOrderings,
  REDACTED,
  type RequestAsSentEndpoint,
  type RequestAsSentOptions,
  type RequestAsSentRow,
} from "@/lib/observatory/request-as-sent";
import { SELLER_RETEST_PAYER_PLACEHOLDER, type SellerRetestRequest } from "@/lib/observatory/seller-retest-requests";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const UA = "vet402-observatory-l1/1.0 (+https://vet402.com/observatory/methodology)";
const RELEASE_MS = Date.parse("2026-12-05T00:00:00.000Z");
const PAYMENT_VALUE = "eyJ4NDAyVmVyc2lvbiI6Miwic2lnbmF0dXJlIjoiMHhkZWFkYmVlZiJ9";

/** jsonb の並べ方（短いキーが先・同じ長さはバイト順）を、入れ子まで当てる。 */
function jsonbOrder(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(jsonbOrder);
  if (typeof v !== "object" || v === null) return v;
  const keys = Object.keys(v).sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
  const o: Record<string, unknown> = {};
  for (const k of keys) o[k] = jsonbOrder((v as Record<string, unknown>)[k]);
  return o;
}

const ORIGINAL_DOC = {
  x402Version: 2,
  accepts: [{ scheme: "exact", network: "eip155:8453" }],
  extensions: {
    bazaar: {
      info: {
        input: {
          queryParams: { token: "0xabc", chain: "base", window: "24h" },
          body: { zeta: 1, alpha: "a b", nested: { second: true, first: [3, 2] } },
        },
      },
    },
  },
};
const RESOURCE_URL = "https://seller.example/api/score";
const SENT = declaredRequestUrlFromDoc({ resourceUrl: RESOURCE_URL, document: ORIGINAL_DOC });
const SENT_BODY = declaredRequestBodyFromDoc(ORIGINAL_DOC);

function row(over: Partial<RequestAsSentRow> = {}, meta: Partial<RequestAsSentRow["meta"]> = {}): RequestAsSentRow {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    attemptedAt: new Date("2026-12-06T00:00:00Z"),
    status: "settled",
    network: "eip155:8453",
    payer: "0x1111111111111111111111111111111111111111",
    blind: false,
    authNonce: "signed",
    meta: {
      requestQuery: "declared",
      requestQuerySha256: sha(SENT.query!),
      requestBody: "declared",
      requestBodySha256: sha(SENT_BODY.body),
      selection: "seller_request",
      sellerRequestId: "seller-a",
      ...meta,
    },
    challengeEvidence: { v: 1, protocol: "x402", document: jsonbOrder(ORIGINAL_DOC) },
    paymentHeaderName: "PAYMENT-SIGNATURE",
    ...over,
  };
}

const SELLER_REQUESTS: SellerRetestRequest[] = [
  { id: "seller-a", requestedOn: "2026-12-01", sellerDomain: "seller.example", url: RESOURCE_URL, method: "POST", network: "eip155:8453", payTo: "0x2", expiresOn: "2027-01-01" },
  { id: "vet402-own", requestedBy: "vet402", requestedOn: "2026-12-01", sellerDomain: "seller.example", url: RESOURCE_URL, method: "POST", network: "eip155:8453", payTo: "0x2", expiresOn: "2027-01-01" },
  {
    id: "seller-get-payer",
    requestedOn: "2026-12-01",
    sellerDomain: "feeds.example",
    url: `https://feeds.example/balances?address=${SELLER_RETEST_PAYER_PLACEHOLDER}`,
    method: "GET",
    network: "eip155:8453",
    payTo: "0x3",
    expiresOn: "2027-01-01",
  },
  {
    id: "seller-post-body",
    requestedOn: "2026-12-01",
    sellerDomain: "rpc.example",
    url: "https://rpc.example/evm",
    method: "POST",
    body: '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}',
    network: "eip155:8453",
    payTo: "0x4",
    expiresOn: "2027-01-01",
  },
  {
    id: "exchange-one",
    requestedBy: "exchange",
    requestedOn: "2026-12-01",
    sellerDomain: "seller.example",
    url: RESOURCE_URL,
    method: "POST",
    network: "eip155:8453",
    payTo: "0x2",
    expiresOn: "2027-01-01",
  },
];

const ENDPOINT: RequestAsSentEndpoint = { resourceUrl: RESOURCE_URL, method: "POST", source: "seller_retest_request" };
const OPTS: RequestAsSentOptions = { any: false, sellerRequests: SELLER_REQUESTS, integrity13EffectiveMs: RELEASE_MS, vet402UserAgent: UA };

test("jsonb で順番を失った宣言から、送ったクエリと本文をそのまま組み立て直す", () => {
  // 前提の確認: jsonb の順番のまま規則に通すと hash は合わない（これが探す理由）。
  const naive = declaredRequestUrlFromDoc({ resourceUrl: RESOURCE_URL, document: jsonbOrder(ORIGINAL_DOC) });
  assert.notEqual(sha(naive.query!), sha(SENT.query!));
  assert.notEqual(sha(declaredRequestBodyFromDoc(jsonbOrder(ORIGINAL_DOC)).body), sha(SENT_BODY.body));

  const r = buildRequestAsSent(row(), ENDPOINT, OPTS);
  assert.ok(!r.refused && r.verified, JSON.stringify(r));
  assert.equal(r.request.url, new URL(SENT.url).href);
  assert.deepEqual(r.request.query, [...new URLSearchParams(SENT.query!).entries()]);
  assert.equal(r.request.body, SENT_BODY.body);
  assert.equal(r.request.method, "POST");
  assert.equal(r.sellerRequestId, "seller-a");
  assert.deepEqual(r.request.headers, [
    { name: "accept", value: "application/json" },
    { name: "user-agent", value: UA },
    { name: "content-type", value: "application/json" },
  ]);
  assert.deepEqual(r.request.paymentHeader, { name: "PAYMENT-SIGNATURE", value: REDACTED });
  assert.ok(r.checks.every((c) => c.ok));
});

test("支払いヘッダーの値は入力に無く、出力にも出ない", () => {
  const r = buildRequestAsSent(row(), ENDPOINT, OPTS);
  const text = JSON.stringify(r);
  assert.ok(!text.includes(PAYMENT_VALUE));
  assert.ok(!r.refused && r.verified);
  assert.equal(r.request.paymentHeader.value, "[redacted]");
  assert.ok(!r.request.headers.some((h) => /payment|authorization/i.test(h.name)));
});

test("hash が合わなければ値を出さず理由を出す", () => {
  const r = buildRequestAsSent(row({}, { requestBodySha256: sha("something else") }), ENDPOINT, OPTS);
  assert.ok(!r.refused && !r.verified);
  assert.ok(!("request" in r));
  assert.deepEqual(r.reasons, ["body_sha256_not_reproduced"]);
});

test("探す数の上限を超えたら verified: false（上限で打ち切ったと分かる）", () => {
  const r = buildRequestAsSent(row({}, { requestBodySha256: sha("nope") }), ENDPOINT, { ...OPTS, maxKeyOrders: 3 });
  assert.ok(!r.refused && !r.verified);
  assert.ok(r.reasons.includes("body_key_order_search_limit"));
});

test("盲検の行は断る（Base でも、引退後でも）", () => {
  const r = buildRequestAsSent(row({ blind: true }), ENDPOINT, { ...OPTS, any: true });
  assert.ok(r.refused);
  assert.equal(r.reason, "blind_purchase");
  assert.ok(!JSON.stringify(r).includes("Mozilla"));
});

test("Integrity 1.3 の発効後の Base 以外の行は User-Agent を決められないので断る。発効前は組み立てる", () => {
  const after = buildRequestAsSent(row({ network: "eip155:42220" }), ENDPOINT, OPTS);
  assert.ok(after.refused);
  assert.equal(after.reason, "user_agent_not_recorded");
  const before = buildRequestAsSent(row({ network: "eip155:42220", attemptedAt: new Date("2026-12-04T23:59:59Z") }), ENDPOINT, OPTS);
  assert.ok(!before.refused && before.verified);
  const unreleased = buildRequestAsSent(row({ network: "eip155:42220" }), ENDPOINT, { ...OPTS, integrity13EffectiveMs: null });
  assert.ok(!unreleased.refused && unreleased.verified);
});

test("有料の要求を出していない行・本文の記録が無い行は断る", () => {
  for (const authNonce of ["none", "presign"] as const) {
    const r = buildRequestAsSent(row({ authNonce }), ENDPOINT, OPTS);
    assert.ok(r.refused);
    assert.equal(r.reason, "no_paid_request");
  }
  const old = buildRequestAsSent(row({}, { requestBody: undefined }), ENDPOINT, OPTS);
  assert.ok(old.refused);
  assert.equal(old.reason, "request_shape_not_recorded");
});

test("売り手の申し込みに結び付かない行は --any が要る（vet402・交換も同じ）", () => {
  for (const meta of [
    { selection: "census", sellerRequestId: undefined },
    { sellerRequestId: "vet402-own" },
    { sellerRequestId: "exchange-one" },
    { sellerRequestId: "gone-from-catalog" },
  ]) {
    const r = buildRequestAsSent(row({}, meta), ENDPOINT, OPTS);
    assert.ok(r.refused, JSON.stringify(meta));
    assert.equal(r.reason, "not_linked_to_seller_request");
    const anyR = buildRequestAsSent(row({}, meta), ENDPOINT, { ...OPTS, any: true });
    assert.ok(!anyR.refused && anyR.verified);
    assert.equal(anyR.sellerRequestId, null);
  }
});

test("依頼の URL の支払い元プレースホルダは行の payer で埋め直す（endpoint 行が新しい payer に上書きされていても）", () => {
  const r = buildRequestAsSent(
    row({ challengeEvidence: { v: 1, protocol: "x402", document: { x402Version: 2, accepts: [] } } }, {
      sellerRequestId: "seller-get-payer",
      requestQuery: "empty",
      requestQuerySha256: undefined,
      requestBody: "none",
      requestBodySha256: undefined,
    }),
    { resourceUrl: "https://feeds.example/balances?address=0x9999999999999999999999999999999999999999", method: "GET", source: "seller_retest_request" },
    OPTS,
  );
  assert.ok(!r.refused && r.verified, JSON.stringify(r));
  assert.equal(r.request.method, "GET");
  assert.deepEqual(r.request.query, [["address", "0x1111111111111111111111111111111111111111"]]);
  assert.equal(r.request.body, null);
  assert.ok(!r.request.headers.some((h) => h.name === "content-type"));
  assert.ok(!r.request.clientHeaders.some((h) => h.name === "content-length"));
});

test("依頼の POST 本文はそのまま送ったもの（hash で確かめる）", () => {
  const body = SELLER_REQUESTS[3]!.body!;
  const ok = buildRequestAsSent(
    row(
      { challengeEvidence: { v: 1, protocol: "x402", document: { x402Version: 2, accepts: [], extensions: { bazaar: { info: { input: { body: { other: 1 } } } } } } } },
      { sellerRequestId: "seller-post-body", requestQuery: "empty", requestQuerySha256: undefined, requestBodySha256: sha(body) },
    ),
    { resourceUrl: "https://rpc.example/evm", method: "POST", source: "seller_retest_request" },
    OPTS,
  );
  assert.ok(!ok.refused && ok.verified, JSON.stringify(ok));
  assert.equal(ok.request.body, body);
});

test("掲載のメソッドと本文の記録が食い違えば verified: false", () => {
  const r = buildRequestAsSent(row(), { ...ENDPOINT, method: "GET" }, { ...OPTS, sellerRequests: [] , any: true });
  assert.ok(!r.refused && !r.verified);
  assert.ok(r.reasons.includes("method_mismatch"));
});

test("keyOrderings は全部の並べ方を重複なく返し、添字に見えるキーは動かさない", () => {
  const all = [...keyOrderings({ b: 1, a: 2, c: 3 })].map((o) => Object.keys(o as object).join(""));
  assert.equal(all.length, 6);
  assert.equal(new Set(all).size, 6);
  const withInt = [...keyOrderings({ x: 1, 2: "a", y: 2 })].map((o) => Object.keys(o as object).join(""));
  assert.deepEqual(withInt.sort(), ["2xy", "2yx"]);
});

test("clientDefaultHeaders は undici の fetch が実際に足すヘッダーと同じ（http を実物で、https は undici の規則の文字列で）", async () => {
  const require = createRequire(import.meta.url);
  const { fetch: undiciFetch } = require("undici") as typeof import("undici");
  const received: string[][] = [];
  const server = http.createServer((req, res) => {
    received.push(req.rawHeaders);
    res.end("ok");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = (server.address() as AddressInfo).port;
    const body = '{"a":1}';
    const url = new URL(`http://127.0.0.1:${port}/p?q=1`);
    await (
      await undiciFetch(url.href, {
        method: "POST",
        redirect: "follow",
        headers: { accept: "application/json", "user-agent": UA, "PAYMENT-SIGNATURE": "x", "content-type": "application/json" },
        body,
      })
    ).text();
    const raw = received[0]!;
    const got = new Map<string, string>();
    for (let i = 0; i < raw.length; i += 2) got.set(raw[i]!.toLowerCase(), raw[i + 1]!);
    const ours = new Set(["accept", "user-agent", "payment-signature", "content-type"]);
    const added = [...got.entries()].filter(([k]) => !ours.has(k)).sort();
    const expected = clientDefaultHeaders(url, body).map((h) => [h.name, h.value] as [string, string]).sort();
    assert.deepEqual(added, expected);
  } finally {
    server.close();
  }
  const src = readFileSync(require.resolve("undici/lib/web/fetch/index.js"), "utf8");
  const https = clientDefaultHeaders(new URL("https://seller.example/"), null).find((h) => h.name === "accept-encoding")!.value;
  assert.ok(src.includes(`'accept-encoding', '${https}'`));
});

test("requestUserAgentKind が vet402 の行は、Integrity 1.3 の発効後の Base 以外の網でも組み立てる", () => {
  const r = buildRequestAsSent(row({ network: "eip155:42220" }, { requestUserAgentKind: "vet402" }), ENDPOINT, OPTS);
  assert.ok(!r.refused && r.verified, JSON.stringify(r));
  assert.deepEqual(r.request.headers.find((h) => h.name === "user-agent"), { name: "user-agent", value: UA });
});

test("requestUserAgentKind が browser_like・blind の行は断り、ブラウザ風の UA を出さない", () => {
  const like = buildRequestAsSent(row({ network: "eip155:42220" }, { requestUserAgentKind: "browser_like" }), ENDPOINT, { ...OPTS, any: true });
  assert.ok(like.refused);
  assert.equal(like.reason, "browser_like_user_agent");
  const blind = buildRequestAsSent(row({}, { requestUserAgentKind: "blind" }), ENDPOINT, { ...OPTS, any: true });
  assert.ok(blind.refused);
  assert.equal(blind.reason, "blind_purchase");
  for (const r of [like, blind]) assert.ok(!JSON.stringify(r).includes("Mozilla"));
});

test("requestUserAgentKind が知らない値なら、キーが無い行と同じに扱う（発効後の Base 以外は断る）", () => {
  const r = buildRequestAsSent(row({ network: "eip155:42220" }, { requestUserAgentKind: "something" }), ENDPOINT, OPTS);
  assert.ok(r.refused);
  assert.equal(r.reason, "user_agent_not_recorded");
});

test("依頼の欄 sendDeclaredQuery: false の行は、作り直すと declared でも refused の記録を一致に数える（欄の無い行は今までどおり不一致）", () => {
  const GET_URL = "https://cartcheck.example/v1/cases";
  const GET_DOC = {
    x402Version: 2,
    accepts: [{ scheme: "exact", network: "eip155:8453" }],
    resource: { url: GET_URL },
    extensions: { bazaar: { info: { input: { type: "http", method: "GET", queryParams: { unit: 1998, tier: 3 } } } } },
  };
  // 前提: 規則に通すと宣言のクエリは足せる形（declared）。
  assert.equal(declaredRequestUrlFromDoc({ resourceUrl: GET_URL, document: GET_DOC }).source, "declared");
  const base = { requestedOn: "2026-12-14", sellerDomain: "cartcheck.example", url: GET_URL, method: "GET" as const, network: "eip155:8453", payTo: "0x5", expiresOn: "2027-01-14" };
  const requests: SellerRetestRequest[] = [
    { id: "cartcheck-old", ...base },
    { id: "cartcheck-r2", ...base, sendDeclaredQuery: false },
  ];
  const opts: RequestAsSentOptions = { ...OPTS, sellerRequests: requests };
  const endpoint: RequestAsSentEndpoint = { resourceUrl: GET_URL, method: "GET", source: "seller_retest_request" };
  const refusedRow = (id: string) =>
    row(
      { challengeEvidence: { v: 1, protocol: "x402", document: jsonbOrder(GET_DOC) } },
      { requestQuery: "refused", requestQuerySha256: undefined, requestBody: "none", requestBodySha256: undefined, sellerRequestId: id },
    );

  const r2 = buildRequestAsSent(refusedRow("cartcheck-r2"), endpoint, opts);
  assert.ok(!r2.refused && r2.verified, JSON.stringify(r2));
  assert.equal(r2.request.url, GET_URL);
  assert.deepEqual(r2.request.query, []);
  assert.equal(r2.checks.find((c) => c.field === "query")?.result, "nothing_added_refused_seller_request_listed_url");

  const old = buildRequestAsSent(refusedRow("cartcheck-old"), endpoint, opts);
  assert.ok(!old.refused && !old.verified, JSON.stringify(old));
  assert.ok(old.reasons.includes("query_record_mismatch"));
  assert.equal(old.checks.find((c) => c.field === "query")?.result, "recorded_refused_vs_rebuilt_declared");
});
