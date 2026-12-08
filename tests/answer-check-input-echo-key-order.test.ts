// Run: npx tsx --test tests/answer-check-input-echo-key-order.test.ts
// input_echo: 保存した 402（jsonb）のキー順が、ランナーが受け取って送った時の順と違っても、
// 記録の sha256 と完全一致する並びが見つかれば送った値を取り直す（2026-12-08）。
import { createHash } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { declaredRequestUrlFromDoc } from "@/lib/observatory/declared-input-rules";
import { checkInputEcho, type StoredAnswer } from "@/lib/observatory/answer-check";
import {
  MAX_KEY_ORDER_CANDIDATES,
  findDeclaredBodyBySha256,
  findDeclaredQueryBySha256,
} from "@/lib/observatory/answer-check/key-order-search";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** Postgres の jsonb と同じ並べ方（キーの長さが短い順、同じ長さはバイト順）で、入れ子まで並べ直す。 */
function jsonbOrder(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(jsonbOrder);
  if (typeof v !== "object" || v === null) return v;
  const keys = Object.keys(v).sort((a, b) => {
    const la = Buffer.byteLength(a), lb = Buffer.byteLength(b);
    return la !== lb ? la - lb : Buffer.compare(Buffer.from(a), Buffer.from(b));
  });
  const o: Record<string, unknown> = {};
  for (const k of keys) o[k] = jsonbOrder((v as Record<string, unknown>)[k]);
  return o;
}

/** jsonb を経た文書（JSON 文字列から読み直したものと同じ形）。 */
const throughJsonb = (doc: unknown) => JSON.parse(JSON.stringify(jsonbOrder(doc)));

const docWith = (input: Record<string, unknown>) => ({ x402Version: 2, accepts: [], extensions: { bazaar: { info: { input } } } });

const base = (over: Partial<StoredAnswer>): StoredAnswer => ({
  purchaseId: "p1",
  endpointKey: "ep1",
  attemptedAt: "2026-12-08T00:00:00.000Z",
  status: "settled",
  httpStatus: 200,
  contentType: "application/json",
  bodyHead: "{}",
  bodyBytes: 2,
  resourceUrl: "https://example.com/api",
  challengeDocument: {},
  requestQuery: null,
  requestQuerySha256: null,
  requestBody: null,
  requestBodySha256: null,
  catalogDeclaredSchema: null,
  l2Reading: null,
  bodyIncomplete: null,
  ...over,
});

function bodyRow(sentBody: Record<string, unknown>, storedBody: Record<string, unknown>, response: Record<string, unknown>): StoredAnswer {
  const head = JSON.stringify(response);
  return base({
    challengeDocument: throughJsonb(docWith({ body: storedBody })),
    requestBody: "declared",
    requestBodySha256: sha(JSON.stringify(sentBody)),
    bodyHead: head,
    bodyBytes: Buffer.byteLength(head),
  });
}

test("基準1 上位のキー順だけ違う本文: 元の sha に一致し、input_echo が判定される", () => {
  const sent = { query: "tokyo weather", limit: 5, lang: "en" };
  const row = bodyRow(sent, sent, { query: "tokyo weather", limit: 5 });
  // 直す前の比べ方（読んだ順で stringify）では合わないことを先に確かめる。
  const asRead = JSON.stringify((row.challengeDocument as ReturnType<typeof docWith>).extensions.bazaar.info.input.body);
  assert.notEqual(sha(asRead), row.requestBodySha256, "jsonb の順では sha が合わない前提");
  const v = checkInputEcho(row);
  assert.notEqual(v.result, "not_checked");
  assert.equal(v.result, "pass");
  assert.equal(v.reason, "echo_match");
});

test("基準1 入れ子のキー順も違う本文: 元の sha に一致し、input_echo が判定される", () => {
  const sent = { prompt: "hi", options: { temperature: 0.2, max_tokens: 64, model: "m1" }, user: "u" };
  const row = bodyRow(sent, sent, { prompt: "hi", user: "u" });
  const v = checkInputEcho(row);
  assert.equal(v.result, "pass");
  const s = findDeclaredBodyBySha256({ document: row.challengeDocument, sha256: row.requestBodySha256! });
  assert.equal(s.found, JSON.stringify(sent), "一致した文字列は送った文字列そのもの");
});

test("基準1 送った値はキー順を戻した文字列から取る: 応答が違う値なら echo_not_confirmed（pass に化けない）", () => {
  const sent = { query: "tokyo", limit: 5 };
  const v = checkInputEcho(bodyRow(sent, sent, { query: "osaka" }));
  assert.equal(v.result, "not_checked");
  assert.equal(v.reason, "echo_not_confirmed");
});

test("基準2 値が1つでも違う本文は sent_values_unverified", () => {
  const sent = { query: "tokyo weather", limit: 5, lang: "en" };
  const stored = { ...sent, limit: 6 };
  const v = checkInputEcho(bodyRow(sent, stored, { query: "tokyo weather", limit: 5 }));
  assert.equal(v.result, "not_checked");
  assert.equal(v.reason, "sent_values_unverified");
  const nested = { a: 1, b: { x: "1", y: "2" } };
  const v2 = checkInputEcho(bodyRow(nested, { a: 1, b: { x: "1", y: "3" } }, { a: 1 }));
  assert.equal(v2.reason, "sent_values_unverified");
});

test("基準3 候補数が上限を超える本文は sent_values_unverified（上限で止まり、固まらない）", () => {
  // 9 キー = 362,880 通り（> 5,040）。値を 1 つ変えて、どの並びでも一致しないようにする。
  const sent: Record<string, unknown> = {};
  for (const k of ["k1", "k22", "k333", "k4444", "k55555", "k666666", "k7777777", "k88888888", "k999999999"]) sent[k] = k;
  const stored = { ...sent, k1: "other" };
  const row = bodyRow(sent, stored, { k1: "k1" });
  const t0 = Date.now();
  const s = findDeclaredBodyBySha256({ document: row.challengeDocument, sha256: row.requestBodySha256! });
  const v = checkInputEcho(row);
  const ms = Date.now() - t0;
  assert.equal(s.found, null);
  assert.equal(s.exhausted, true);
  assert.equal(s.tried, MAX_KEY_ORDER_CANDIDATES);
  assert.equal(v.reason, "sent_values_unverified");
  assert.ok(ms < 3000, `上限で止まる（${ms}ms）`);
  console.log(`# 基準3: tried=${s.tried} exhausted=${s.exhausted} 2回分=${ms}ms`);
});

test("基準3 上限の内側でだけ見つかる: 既定の上限なら一致、上限を 1 に絞ると見つからない", () => {
  const sent = { b: 1, a: 2 };
  const row = bodyRow(sent, sent, { a: 2 });
  assert.equal(findDeclaredBodyBySha256({ document: row.challengeDocument, sha256: row.requestBodySha256!, max: 1 }).found, null);
  assert.equal(findDeclaredBodyBySha256({ document: row.challengeDocument, sha256: row.requestBodySha256! }).found, '{"b":1,"a":2}');
});

function queryRow(sentParams: Record<string, unknown>, storedParams: Record<string, unknown>, response: Record<string, unknown>): StoredAnswer {
  const url = "https://example.com/quote";
  const sent = declaredRequestUrlFromDoc({ resourceUrl: url, document: docWith({ queryParams: sentParams }) });
  assert.equal(sent.source, "declared");
  const head = JSON.stringify(response);
  return base({
    resourceUrl: url,
    challengeDocument: throughJsonb(docWith({ queryParams: storedParams })),
    requestQuery: "declared",
    requestQuerySha256: sha(sent.query!),
    bodyHead: head,
    bodyBytes: Buffer.byteLength(head),
  });
}

test("基準4 クエリのキー順だけ違う: 元の sha に一致し、input_echo が判定される", () => {
  const sent = { symbol: "AAPL", exchange: "NYSE", at: "2026-12-25T14:30:00Z" };
  const row = queryRow(sent, sent, { symbol: "AAPL", exchange: "NYSE" });
  const asRead = declaredRequestUrlFromDoc({ resourceUrl: row.resourceUrl!, document: row.challengeDocument });
  assert.notEqual(sha(asRead.query!), row.requestQuerySha256, "jsonb の順では sha が合わない前提");
  const v = checkInputEcho(row);
  assert.equal(v.result, "pass");
  const s = findDeclaredQueryBySha256({ resourceUrl: row.resourceUrl!, document: row.challengeDocument, sha256: row.requestQuerySha256! });
  assert.equal(s.found, "symbol=AAPL&exchange=NYSE&at=2026-12-25T14%3A30%3A00Z");
});

test("基準4 クエリの値が1つでも違うと sent_values_unverified", () => {
  const sent = { symbol: "AAPL", exchange: "NYSE", at: "2026-12-25T14:30:00Z" };
  const v = checkInputEcho(queryRow(sent, { ...sent, exchange: "NASDAQ" }, { symbol: "AAPL" }));
  assert.equal(v.result, "not_checked");
  assert.equal(v.reason, "sent_values_unverified");
});

test("記録の sha が無い行は探さず sent_values_unverified", () => {
  const sent = { b: 1, a: 2 };
  const row = { ...bodyRow(sent, sent, { a: 2 }), requestBodySha256: null };
  assert.equal(checkInputEcho(row).reason, "sent_values_unverified");
});
