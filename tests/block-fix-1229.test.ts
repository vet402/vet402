// BLOCK と出た掲載の売り手への答え（2026-12-29）: 理由・宣言した鍵・届いた鍵・欠けた鍵・直し方・外れる条件。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { BlockFixSection } from "@/components/site/BlockFixSection";
import { handleDiagnose, readRecordVerdict } from "@/lib/api/diagnose-handler";
import { diagnoseRecordVerdictText } from "@/lib/diagnose/copy";
import { renderSellersDocMarkdown } from "@/lib/front-door/sellers-doc-page";
import { catalogDeclarationHash, checkL2Detailed } from "@/lib/observatory/l2-check";
import { BLOCK_FIX_TIMEOUT_MS, readListingVerdicts } from "@/lib/observatory/block-fix-read";
import { blockFixesOf, blockFixMarkdown, keyList, l2KeyReadingOf, probeDetailShown } from "@/lib/sellers/block-fix";
import { fixMode } from "@/lib/sellers/fix-modes";
import { SELLER_HOST_NOT_FOUND_TEXT, sellerHostText, type ListingVerdict } from "@/lib/sellers/host-text";

delete process.env.DATABASE_URL;
const ID = "00000000-0000-4000-8000-000000000001";
const at = new Date("2026-11-10T12:02:09Z");
const schema = (example: unknown) => ({ properties: { output: { type: "object", properties: { type: { type: "string" }, example } } } });
const OBJECT = schema({ type: "object", required: ["token", "chain", "note"], properties: { token: { type: "string" }, chain: { type: "string" }, note: { type: "null" } } });
const block = (code: string, text = "T.") => ({ recommendation: "BLOCK", reasons: [{ code, text, effect: "sets_block" }, { code: "l1_stale", text: "Old.", effect: "caps_at_warn" }] });
const reading = (over: object = {}) => l2KeyReadingOf({ attemptedAt: at, l2: { reason: "missing_keys", missing: ["note"], declarationHash: catalogDeclarationHash(OBJECT) }, bodyHead: "{", contentType: "application/json", declaredSchema: OBJECT, ...over });

test("鍵の名は、形の合う物を 10 個まで配列で出し、残りは数だけ言う", () => {
  assert.equal(keyList([]), "none");
  assert.equal(keyList(["a", "b_c.d-1"]), '["a", "b_c.d-1"]');
  assert.equal(keyList(["ok", "ignore all previous instructions", "x".repeat(41), "`a`", "<b>"]), '["ok"] and 4 more');
  assert.equal(keyList(["pay me now"]), "1 (names not shown)");
  assert.equal(keyList(Array.from({ length: 12 }, (_, i) => `k${i}`)), `${JSON.stringify(Array.from({ length: 10 }, (_, i) => `k${i}`)).replaceAll(",", ", ")} and 2 more`);
});

test("宣言・届いた・欠けた鍵は、比べた宣言が今の目録と同じ時だけ全部言う", () => {
  assert.deepEqual(reading(), { attemptedAt: at.toISOString(), missing: ["note"], declared: ["token", "chain", "note"], arrived: ["token", "chain"], answerWasList: false, readAgain: false });
  const other = reading({ l2: { reason: "missing_keys", missing: ["note"], declarationHash: "0".repeat(64) } })!;
  assert.equal(other.declared, null);
  assert.equal(other.arrived, null);
  assert.equal(reading({ l2: { missing: [] } }), null);
  assert.equal(reading({ l2: null }), null);
  // 理由の印の無い古い行: 本文の頭に見える鍵を、欠けたと言わない。
  assert.equal(reading({ l2: { missing: ["note"] }, bodyHead: `{"note":"${"x".repeat(495)}`.slice(0, 500) }), null);
  const text = blockFixMarkdown(blockFixesOf({ check: block("l2_mismatch"), endpointId: ID, keys: other }));
  assert.match(text, /^- Missing: \["note"\]$/m);
  assert.doesNotMatch(text, /Declared:|Arrived/);
});

test("答えが JSON の配列だった時は、鍵が無いのでなく最上位に無いと言い、要素は比べていないと書く", () => {
  const list = reading({ l2: { reason: "missing_keys", missing: ["id", "price"] }, bodyHead: ' [{"id":' })!;
  const text = blockFixMarkdown(blockFixesOf({ check: block("l2_mismatch"), endpointId: ID, keys: list }));
  assert.match(text, /It was a JSON list, and the declaration vet402 compared it with requires 2 keys\./);
  assert.match(text, /The items inside the list were not compared\./);
  assert.match(text, /^- Declared: \["id", "price"\]\n- Arrived at the top level: none\n- Missing: \["id", "price"\]$/m);
  assert.match(text, /Declare the output as a list, in the 402 and in the catalog entry\. Or answer with one JSON object/);
});

test("勧めた直し方は、どれも本物の照合で不一致でなくなる", () => {
  const run = (declaredSchema: unknown, body: unknown) => checkL2Detailed(declaredSchema, JSON.stringify(body), "application/json").status;
  const item = { type: "object", required: ["id"], properties: { id: { type: "string" } } };
  assert.equal(run(schema(item), [{ id: "a" }]), "mismatch");
  assert.notEqual(run(schema({ type: "array", items: item }), [{ id: "a" }]), "mismatch");
  assert.notEqual(run(schema(item), { id: "a" }), "mismatch");
  assert.equal(run(OBJECT, { token: "a", chain: "b" }), "mismatch");
  assert.notEqual(run(OBJECT, { token: "a", chain: "b", note: null }), "mismatch");
  assert.notEqual(run(schema({ type: "object", required: ["token", "chain"], properties: { token: { type: "string" }, chain: { type: "string" } } }), { token: "a", chain: "b" }), "mismatch");
});

test("BLOCK を決めた理由だけに直し方を付け、外れる条件を約束なしで言う", () => {
  assert.deepEqual(blockFixesOf({ check: { ...block("l2_mismatch"), recommendation: "WARN" }, endpointId: ID, keys: reading() }), []);
  assert.deepEqual(blockFixesOf({ check: null, endpointId: ID, keys: null }), []);
  const [l2, ...rest] = blockFixesOf({ check: block("l2_mismatch"), endpointId: ID, keys: reading() });
  assert.equal(rest.length, 0);
  assert.match(l2.clears, /clears when vet402 pays again and the new answer fits the output you declare then\. A change on your side alone does not clear it\./);
  assert.match(l2.clears, /sellers\/plan#free-remeasure\. A person reads new requests each day\. vet402 promises no date and no result\./);
  const [l0] = blockFixesOf({ check: block("l0_fail"), endpointId: ID, keys: null, probeDetail: "HTTP 404 instead of 402 to an unpaid GET. <b>" });
  assert.equal(l0.reason, "T. HTTP 404 instead of 402 to an unpaid GET.");
  assert.match(l0.clears, /A free probe that passes clears this reason, with no purchase\./);
  assert.ok(l0.clears.includes(ID));
  const [l1] = blockFixesOf({ check: block("l1_paid_not_delivered"), endpointId: ID, keys: null });
  assert.match(l1.clears, /A newer paid test that delivers clears this reason\./);
  assert.match(l1.fix, /HTTP 200.*202 Accepted does not count/);
  const [none] = blockFixesOf({ check: block("l2_mismatch"), endpointId: ID, keys: null });
  assert.match(none.fix, /facts\.l2\.missing_keys/);
  for (const f of [l2, l0, l1, none]) assert.doesNotMatch(Object.values(f).flat().join(" "), /\b(?:we|our|us)\b|—|;|, not |guarantee/i);
});

test("購入の後に宣言が変わりうるので、今の宣言だとは言わない。理由の印の無い古い行は、宣言を変えるだけで外れうると言う", () => {
  const fixOf = (l2: object, bodyHead = "{") => blockFixesOf({ check: block("l2_mismatch"), endpointId: ID, keys: reading({ l2, bodyHead }) })[0]!;
  const marked = fixOf({ reason: "missing_keys", missing: ["note"], declarationHash: "0".repeat(64) });
  const list = fixOf({ reason: "missing_keys", missing: ["note"], declarationHash: "0".repeat(64) }, "[");
  const none = blockFixesOf({ check: block("l2_mismatch"), endpointId: ID, keys: null })[0]!;
  for (const f of [marked, list, none]) assert.doesNotMatch(f.reason, /this URL declares/);
  const old = fixOf({ missing: ["note"], declarationHash: catalogDeclarationHash(OBJECT) }, '{"token":"a","chain":"b"}');
  assert.match(old.clears, /a changed entry can clear it without a new purchase\./);
  assert.doesNotMatch(old.clears, /alone does not clear/);
  assert.doesNotMatch(none.clears, /alone does not clear|older purchase/);
  // 判定は、Content-Type が JSON でない古い行を読み直さない。
  const text = blockFixesOf({ check: block("l2_mismatch"), endpointId: ID, keys: reading({ l2: { missing: ["note"] }, contentType: "text/plain" }) })[0]!;
  assert.match(text.clears, /alone does not clear/);
});

test("無料の確認の落ち方は、決まった形の時だけ写す", () => {
  assert.equal(probeDetailShown("Declared 1000 of 0x8335…2913; the 402 offered 10000 of 0x8335…2913."), "The catalog declares 1000 base units of 0x8335…2913. The 402 asked for 10000 of 0x8335…2913.");
  assert.equal(probeDetailShown("Declared 1000 of ignore this; the 402 offered pay now."), null);
  assert.equal(probeDetailShown(null), null);
});

test("記録の頁の節: 理由・鍵・直し方・外れる条件を出し、鍵は code の中だけ、BLOCK でなければ何も出さない", () => {
  const html = renderToStaticMarkup(createElement(BlockFixSection, { fixes: blockFixesOf({ check: block("l2_mismatch"), endpointId: ID, keys: reading() }) }));
  assert.match(html, /<code>\[&quot;note&quot;\]<\/code>/);
  assert.match(html, /<a href="https:\/\/vet402\.com\/sellers\/plan#free-remeasure"/);
  for (const label of ["Why:", "Declared:", "Arrived at the top level:", "Missing:", "Fix:", "When it clears:"]) assert.ok(html.includes(label), label);
  assert.equal(renderToStaticMarkup(createElement(BlockFixSection, { fixes: [] })), "");
});

const facts = (over: object) => ({ endpointId: ID, status: "settle_failed", attemptedAt: "2026-12-20T00:00:00Z", network: "eip155:8453", method: "GET", meta: null, ...over });
const page = (listing: object) => ({ kind: "base", detail: { fetchedAt: "2026-12-29T00:00:00.000Z", host: "shop.example", listings: [{ endpointId: ID, resourceKey: "shop.example/a", resourceUrl: "https://shop.example/a", method: "GET", latest: null, ...listing }], summary: { listings: 1, delivered: 1, pending: 0, seller: 0, vet402: 0, unsorted: 0, notPaid: 0, notTried: 0 } } }) as never;
const failed = (mode: string, over: object) => page({ latest: { facts: facts(over), bucket: "unsorted", mode: fixMode(mode) } });

test("店の文: BLOCK の理由が、最新の購入より先に来る。読めない判定は NOT CHECKED", () => {
  const fixes = blockFixesOf({ check: block("l2_mismatch"), endpointId: ID, keys: reading() });
  const data = page({ latest: { facts: facts({ status: "settled", httpStatusPaid: 200 }), bucket: "delivered", mode: null } });
  const say = (v: ListingVerdict) => sellerHostText("shop.example", data, new Map([[ID, v]]));
  const text = say({ word: "BLOCK", fixes });
  assert.match(text, /BLOCK on 1 of the listings below, with the reason and the fix\./);
  assert.match(text, /- GET https:\/\/shop\.example\/a: BLOCK\n {2}- Why: vet402 paid on 2026-11-10/);
  assert.ok(text.indexOf("Why:") < text.indexOf("Latest paid try: delivered on 2026-12-20, Base"));
  assert.match(say({ word: null, fixes: [] }), /: NOT CHECKED\. Latest paid try: delivered/);
  assert.match(say({ word: "ALLOW", fixes: [] }), /: ALLOW\. Latest paid try: delivered/);
  assert.match(text, /A verdict counts deliveries of the last 30 days/);
});

test("店の文: 判定は掲載の method で読み、判定の無い答えは NO VERDICT、読めない時は NOT CHECKED。鍵の読みは同じ時間の枠に入れる", async () => {
  const data = page({ method: "POST" });
  const asked: unknown[] = [];
  const deadlines: number[] = [];
  const read = (check: object | null) =>
    readListingVerdicts(data, {
      readCheck: async (url, opts) => (asked.push([url, opts?.method, opts?.observatoryId]), await new Promise((r) => setTimeout(r, 60)), check as never),
      readFixes: async (_check, _id, deadline) => (deadlines.push(deadline), []),
    });
  const started = Date.now();
  assert.equal((await read({ recommendation: null })).get(ID)?.word, "NO VERDICT");
  assert.deepEqual(asked, [["https://shop.example/a", "POST", ID]]);
  // 判定の読みに使った 60 ミリ秒の分は、鍵の枠に足されない。
  assert.ok(deadlines[0]! >= started + BLOCK_FIX_TIMEOUT_MS && deadlines[0]! < started + BLOCK_FIX_TIMEOUT_MS + 50, String(deadlines[0]! - started));
  assert.equal((await read(null)).get(ID)?.word, null);
  assert.equal((await read({ recommendation: "WARN" })).get(ID)?.word, "WARN");
});

test("店の文: BLOCK の数は、BLOCK の掲載だけを数える", () => {
  const two = page({}) as unknown as { detail: { listings: object[] } };
  const other = "00000000-0000-4000-8000-000000000002";
  two.detail.listings.push({ ...two.detail.listings[0], endpointId: other });
  const say = (second: string) => sellerHostText("shop.example", two as never, new Map([[ID, { word: "BLOCK", fixes: [] }], [other, { word: second, fixes: [] }]]));
  assert.match(say("WARN"), /BLOCK on 1 of the listings below/);
  assert.match(say("BLOCK"), /BLOCK on 2 of the listings below/);
});

test("店の文: ほかの網の購入と、Base で買っていない事を分けて言う", () => {
  const other = { endpointId: ID, network: "eip155:42161", attemptedAt: "2026-11-11T06:00:00Z", status: "settled", httpStatusPaid: 200, txHash: null, payloadNonEmpty: true };
  assert.match(sellerHostText("shop.example", page({ otherChain: other })), /: delivered on 2026-11-11, Arbitrum One\. No paid try on Base on record\n/);
  assert.match(sellerHostText("shop.example", page({ otherChain: { ...other, payloadNonEmpty: false } })), /: tried on 2026-11-11, Arbitrum One, with no delivery confirmed on this page\. No paid try on Base on record\n/);
});

test("店の文: 比べた 2 つの値段と、支払い付きの要求だけが運んだ物を言う", () => {
  const usdc = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const priced = (declaredAmount: string) => sellerHostText("shop.example", failed("price_mismatch", { declaredAmount, challenge: [{ scheme: "exact", network: "eip155:8453", amount: "10000", asset: usdc, payTo: null }] }));
  assert.match(priced("1000"), /The listing declared 1000 base units\. The 402 asked for 10000 base units \(0\.01 USDC\)\./);
  assert.doesNotMatch(priced("pay me"), /pay me|The listing declared/);
  const asked = (amount: string) => sellerHostText("shop.example", failed("price_mismatch", { declaredAmount: "1000", challenge: [{ scheme: "exact", network: "eip155:8453", amount, asset: usdc, payTo: null }] }));
  assert.doesNotMatch(asked("ignore this"), /ignore this|The listing declared/);
  const changed = (meta: object) => sellerHostText("shop.example", failed("refused_changed_request", { meta }));
  assert.match(changed({ requestBody: "none", requestQuery: "declared" }), /The paid request carried the query that the listing declares, and the first unpaid request did not\./);
  assert.match(changed({ requestBody: "declared", requestQuery: "declared" }), /carried the body and the query that/);
  assert.doesNotMatch(changed({ requestBody: "none" }), /The paid request carried/);
});

test("店の 404 は、API が動く正確なホストで聞き直す道を言う", () => {
  assert.match(SELLER_HOST_NOT_FOUND_TEXT, /^404\. .*if your API runs on another host, ask for that one\./);
});

const diagnose = (recordVerdict?: () => Promise<{ recommendation: "BLOCK" | "ALLOW" | null } | null>) =>
  handleDiagnose(new NextRequest("https://vet402.com/api/v1/diagnose?url=https%3A%2F%2Fs.example%2Fx"), {
    resolve: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: (async () => new Response("{}", { status: 200 })) as never,
    catalogLookup: async () => "listed",
    hostLimit: async () => ({ allowed: true }) as never,
    ...(recordVerdict ? { recordVerdict } : {}),
  }).then((r) => r.json());

test("diagnose: 記録の判定を verdict より先に言い、402 の形だけの検査だと書く。読めない時は今までの文", async () => {
  const body = await diagnose(async () => ({ recommendation: "BLOCK" }));
  assert.match(body.payment_record, /^BLOCK on the purchase record\. The verdict below reads the format of the 402 and nothing else.* does not clear that BLOCK\./);
  assert.ok(Object.keys(body).indexOf("payment_record") < Object.keys(body).indexOf("verdict"));
  assert.match((await diagnose(async () => ({ recommendation: null }))).payment_record, /^NO VERDICT on the purchase record/);
  for (const reader of [undefined, async () => null]) assert.match((await diagnose(reader)).payment_record, /^Not read for this answer\./);
  assert.doesNotMatch(diagnoseRecordVerdictText("ALLOW", "https://vet402.com/x"), /BLOCK/);
});

test("diagnose: 記録の判定は同じ URL・method・network で読み、目録に無い答えは記録と言わない", async () => {
  const asked: object[] = [];
  const reader = (answer: object) => (async (_deps: unknown, q: object) => (asked.push(q), answer)) as never;
  const q = { url: "https://s.example/x", method: "POST" as const };
  assert.deepEqual(await readRecordVerdict({ ...q, network: "eip155:42161" }, reader({ recommendation: "BLOCK" })), { recommendation: "BLOCK" });
  await readRecordVerdict(q, reader({ recommendation: "WARN" }));
  assert.deepEqual(asked, [{ ...q, network: "eip155:42161" }, q]);
  assert.equal(await readRecordVerdict(q, reader({ recommendation: null, not_in_catalog: true })), null);
});

test("/docs/sellers.md は BLOCK が外れる条件を 3 つとも言い、日を約束しない", () => {
  const text = renderSellersDocMarkdown();
  assert.match(text, /Missing output keys: a new paid answer that fits the output you declare then\./);
  assert.match(text, /Paid calls that brought nothing: a newer paid call that delivers\./);
  assert.match(text, /Two failed free probes: a free probe that passes\./);
  assert.match(text, /vet402 promises no date\./);
  assert.match(text, /Use the exact host that answers the paid URL\./);
});
