// ============================================================
// 判定規則 2026-09-29.3（監査 6 周目・判定 API の重要度 高）と、理由コードの表の一致。
//
//   1. お金が動いていない失敗で BLOCK にしない。L1 の BLOCK は「お金が動いたのに届かなかった」2 回以上だけ
//      （weather.cyberwarex.com/forecast: 502・tx なし ×3、/sellers は 3 行とも not sorted: vet402 unproven で BLOCK だった）。
//      お金が動いていない失敗は /sellers の売り手の側（確定）だけ数える（WARN まで）。unproven・once は数えない。
//   2. l2_mismatch で欠けたキーの記録が無いものは l2_mismatch_unexplained・WARN（x402.twit.sh/users/following）。
//      L2 の evidence に mismatch_kind と content_type。
//   3. 理由コードの表（src/lib/decision/reason-codes.ts）＝ /docs/api#reason-codes ＝ openapi の DecisionReasonCode。
//      rules.ts が出しうる語は表に全部ある。
// ============================================================
import { apiDocsPageText } from "./lib/api-docs-source";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  assembleSellerFacts,
  l1NotCountedOf,
  l1TimelineOf,
  l2EvidenceOf,
  l2ContentTypeOf,
  notCountedReasonOf,
  rowViewOf,
  type PurchaseInput,
  type SellerFactsInput,
  type SellerRowView,
} from "@/lib/decision/seller-facts";
import { decidePayer, decidePayee, L2_MISMATCH_UNEXPLAINED, type PayerOptions } from "@/lib/decision/rules";
import {
  L2_EXAMPLE_KEYS_RULES_ROW,
  NAMED_NETWORK_RULES_ROW,
  PAY_TO_SANCTIONS_BLOCK_RULES_ROW,
  CELO_ACCEPT_VERDICT_RULES_ROW,
  L2_CATALOG_SIBLING_SHADOW_RULES_ROW,
  L2_EXAMPLE_QUERY_SIBLING_RULES_ROW,
  rulesVersionAt,
} from "@/lib/decision/rules-version";
import { withNetworkCap } from "@/lib/answer-summary/network-cap";
import { REASON_CODES, FIXED_REASON_CODES, reasonCodeDocOf } from "@/lib/decision/reason-codes";
import type { BuyerFacts, SellerFacts } from "@/lib/decision/types";

const NOW = new Date("2026-09-29T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();
const PROBES = [
  { probedAt: daysAgo(0.1), verdict: "pass", dialect: "v2", failReason: null, priceAmount: "declared", priceAsset: null, payTo: "declared" },
  { probedAt: daysAgo(1), verdict: "pass", dialect: "v2", failReason: null, priceAmount: "declared", priceAsset: null, payTo: "declared" },
];
let seq = 0;
const row = (d: number, over: Partial<PurchaseInput>): PurchaseInput => ({
  attemptedAt: daysAgo(d),
  status: "settled",
  latencyMs: 300,
  httpStatusPaid: 200,
  payloadNonEmpty: true,
  l2Schema: "no_declaration",
  txHash: `0x${(++seq).toString(16).padStart(64, "0")}`,
  network: "eip155:8453",
  requestMeta: { requestBody: "none" },
  ...over,
});
const view = (bucket: SellerRowView["bucket"], modeKey: string | null, money: SellerRowView["money"] = "unknown"): SellerRowView => ({
  bucket,
  modeKey,
  held: null,
  money,
  delivered: false,
});
const UNPROVEN = view("unsorted", "funds_unproven");
const ONCE = view("unsorted", "server_error_paid_once");
const CONFIRMED = view("seller", "server_error_paid");
/** weather.cyberwarex.com 型: settle_failed・502・tx なし（お金が動いていない）。 */
const unpaid502 = (d: number, view: SellerRowView | null) => row(d, { status: "settle_failed", httpStatusPaid: 502, txHash: null, sellerView: view });
/** cnvrt.ing 型: settled・500（お金が動いた未配達）。/sellers の分類が unproven でも数える。 */
const paid500 = (d: number, v: SellerRowView | null = { ...UNPROVEN, money: "moved" }) => row(d, { httpStatusPaid: 500, sellerView: v });

function inputOf(purchases: PurchaseInput[], declaredSchema: unknown = null): SellerFactsInput {
  const sorted = [...purchases].sort((a, b) => (a.attemptedAt < b.attemptedAt ? 1 : -1));
  return {
    probes: PROBES,
    purchases: sorted,
    settlements30d: { raw: 46, real: 46, test: 0, uniquePayersReal: 5 },
    payees: ["eip155:8453:0xb"],
    declaredSchema,
    method: "GET",
    declaredInput: null,
    lastAttemptAt: sorted[0]?.attemptedAt ?? null,
  };
}
function run(purchases: PurchaseInput[], declaredSchema: unknown = null) {
  const input = inputOf(purchases, declaredSchema);
  const facts = assembleSellerFacts(input);
  const options: PayerOptions = { l1NotCounted: l1NotCountedOf(input, NOW.getTime()), l1Timeline: l1TimelineOf(input, NOW.getTime()), now: NOW };
  return { input, facts, d: decidePayer(facts, options) };
}

test("版: Integrity 1.3 は 2026-12-05 より前 2026-11-30.1、以後 2026-12-05.1", () => {
  assert.equal(rulesVersionAt(new Date("2026-12-04T23:59:59.000Z")), "2026-11-30.1");
  assert.equal(rulesVersionAt(new Date("2026-12-05T00:00:00.000Z")), "2026-12-05.1");
  assert.equal(rulesVersionAt(new Date("2026-12-07T23:59:59.000Z")), "2026-12-05.1");
  // 2026-12-08.1: 202 Accepted・応答なしを l1_paid_not_delivered から外し l1_paid_result_unseen にした（rules-version.ts LATER_RULES_ROWS）。
  assert.equal(rulesVersionAt(new Date("2026-12-08T00:00:00.000Z")), "2026-12-08.1");
  assert.equal(rulesVersionAt(new Date("2026-12-08T05:59:59.000Z")), "2026-12-08.1");
  // 2026-12-08.2: 202 の結果を支払いなしの GET で取り、完了と確かめた行を届いたに数える（発効の後に取りに行った行だけ）。
  assert.equal(rulesVersionAt(new Date("2026-12-08T06:00:00.000Z")), "2026-12-08.2");
  assert.equal(rulesVersionAt(new Date("2026-12-08T23:59:59.000Z")), "2026-12-08.2");
  // 2026-12-09.1: 取りに行った 202 の結果に状態の語以外の中身を求め、L2 も当てる。追いかけて final の failed・gone は売り手の側の候補。
  assert.equal(rulesVersionAt(new Date("2026-12-09T00:00:00.000Z")), "2026-12-09.1");
  assert.equal(rulesVersionAt(new Date("2026-12-11T23:59:59.999Z")), "2026-12-09.1");
  // 2026-12-12.1: find の語。2026-12-12.2: 仕事への合い方。2026-12-12.3: 1語と URL も同じ門。判定の数え方は変えない。
  assert.equal(rulesVersionAt(new Date("2026-12-12T00:00:00.000Z")), "2026-12-12.1");
  assert.equal(rulesVersionAt(new Date("2026-12-12T00:00:01.000Z")), "2026-12-12.2");
  assert.equal(rulesVersionAt(new Date("2026-12-12T00:59:59.000Z")), "2026-12-12.2");
  assert.equal(rulesVersionAt(new Date("2026-12-12T01:00:00.000Z")), "2026-12-12.3");
  assert.equal(rulesVersionAt(new Date("2026-12-24T09:59:59.999Z")), "2026-12-12.3");
  assert.equal(rulesVersionAt(new Date("2026-12-24T10:00:00.000Z")), "2026-12-24.1");
  assert.equal(rulesVersionAt(new Date("2026-12-24T11:59:59.999Z")), "2026-12-24.1");
  assert.equal(rulesVersionAt(new Date("2026-12-24T12:00:00.000Z")), "2026-12-24.2");
  assert.equal(rulesVersionAt(new Date("2026-12-24T13:59:59.999Z")), "2026-12-24.2");
  assert.equal(rulesVersionAt(new Date("2026-12-24T14:00:00.000Z")), "2026-12-24.3");
  assert.equal(rulesVersionAt(new Date("2026-12-25T10:59:59.999Z")), "2026-12-24.3");
  assert.equal(rulesVersionAt(new Date("2026-12-25T11:00:00.000Z")), "2026-12-25.1");
  assert.equal(rulesVersionAt(new Date("2026-12-27T18:30:00.000Z")), "2026-12-27.2");
  assert.equal(rulesVersionAt(new Date(Date.parse(L2_EXAMPLE_KEYS_RULES_ROW.effectiveAtUtc) - 1)), "2026-12-27.2");
  assert.equal(rulesVersionAt(new Date(Date.parse(NAMED_NETWORK_RULES_ROW.effectiveAtUtc) - 1)), L2_EXAMPLE_KEYS_RULES_ROW.version);
  assert.equal(rulesVersionAt(new Date(Date.parse(PAY_TO_SANCTIONS_BLOCK_RULES_ROW.effectiveAtUtc) - 1)), NAMED_NETWORK_RULES_ROW.version);
  assert.equal(rulesVersionAt(new Date(Date.parse(L2_CATALOG_SIBLING_SHADOW_RULES_ROW.effectiveAtUtc) - 1)), PAY_TO_SANCTIONS_BLOCK_RULES_ROW.version);
  assert.equal(rulesVersionAt(new Date(Date.parse(L2_EXAMPLE_QUERY_SIBLING_RULES_ROW.effectiveAtUtc) - 1)), L2_CATALOG_SIBLING_SHADOW_RULES_ROW.version);
  assert.equal(rulesVersionAt(new Date(Date.parse(CELO_ACCEPT_VERDICT_RULES_ROW.effectiveAtUtc) - 1)), L2_EXAMPLE_QUERY_SIBLING_RULES_ROW.version);
  assert.equal(rulesVersionAt(new Date("2030-01-01T00:00:00.000Z")), CELO_ACCEPT_VERDICT_RULES_ROW.version);
});

// ------------------------------------------------------------------
// 1. お金が動いていない失敗
// ------------------------------------------------------------------
test("weather.cyberwarex.com 型: お金の動いていない 502 ×3（/sellers で vet402 unproven）は数えない → WARN・l1_inconclusive・l1_not_counted_unproven", () => {
  const { d, input } = run([unpaid502(2, UNPROVEN), unpaid502(9, UNPROVEN), unpaid502(17, UNPROVEN)]);
  assert.equal(d.recommendation, "WARN");
  assert.ok(d.reason_codes.includes("l1_inconclusive"), d.reason_codes.join(","));
  assert.ok(d.reason_codes.includes("l1_not_counted_unproven"));
  assert.ok(!d.reason_codes.includes("l1_never_delivered"));
  assert.deepEqual(l1NotCountedOf(input, NOW.getTime()).by, { vet402_side: 0, held: 0, no_charge: 0, unproven: 3, unconfirmed: 0, settlement_unknown: 0 });
});

test("お金の動いていない失敗が /sellers で売り手の側（確定）でも、単独では BLOCK にしない（WARN・l1_never_delivered）", () => {
  const { d } = run([unpaid502(2, CONFIRMED), unpaid502(9, CONFIRMED), unpaid502(17, CONFIRMED), unpaid502(20, CONFIRMED)]);
  assert.equal(d.recommendation, "WARN");
  assert.ok(d.reason_codes.includes("l1_never_delivered"));
  assert.ok(!d.reason_codes.includes("l1_paid_not_delivered"));
});

test("売り手の側だが 1 日だけ（once）は数えない → l1_not_counted_unconfirmed", () => {
  const { d } = run([unpaid502(2, ONCE)]);
  assert.equal(d.recommendation, "WARN");
  assert.ok(d.reason_codes.includes("l1_not_counted_unconfirmed"));
  assert.ok(d.reason_codes.includes("l1_inconclusive"));
});

test("分類が読めない（sellerView なし）行は同じ分類関数を行の事実に当てる: 条件の記録が無ければ not sorted（WARN まで）", () => {
  const { d } = run([unpaid502(2, null), unpaid502(9, null), unpaid502(17, null)]);
  assert.equal(d.recommendation, "WARN");
  assert.ok(d.reason_codes.includes("l1_inconclusive"));
  assert.ok(d.reason_codes.includes("l1_not_counted_unproven"));
});

test("2026-09-29.4 cnvrt.ing 型: お金が動いた未配達 2 回でも /sellers の分類が unproven なら WARN（売り手の側（確定）だけ BLOCK）", () => {
  const { d } = run([paid500(13), paid500(28)]);
  assert.equal(d.recommendation, "WARN");
  assert.ok(d.reason_codes.includes("l1_paid_not_delivered"));
  assert.ok(d.reason_codes.includes("l1_not_counted_unproven"));
  const confirmed = run([paid500(13, { ...CONFIRMED, money: "moved" }), paid500(28, { ...CONFIRMED, money: "moved" })]).d;
  assert.equal(confirmed.recommendation, "BLOCK");
});

test("配達の後にお金の動いていない失敗（unproven）が最新でも l1_latest_failed にしない（数えない）", () => {
  const { d } = run([row(10, {}), unpaid502(1, UNPROVEN)]);
  assert.equal(d.recommendation, "ALLOW");
  assert.ok(!d.reason_codes.includes("l1_latest_failed"));
  const confirmed = run([row(10, {}), unpaid502(1, CONFIRMED)]).d;
  assert.equal(confirmed.recommendation, "WARN");
  assert.ok(confirmed.reason_codes.includes("l1_latest_failed"));
});

test("notCountedReasonOf: 分類（classifySellerRow の結果）→ 判定の除外理由。「数える」＝届いた・売り手の側（確定）", () => {
  const p = unpaid502(1, null);
  assert.equal(notCountedReasonOf(CONFIRMED, p), null);
  assert.equal(notCountedReasonOf({ ...CONFIRMED, bucket: "delivered", modeKey: null, delivered: true, money: "moved" }, p), null);
  assert.equal(notCountedReasonOf(ONCE, p), "unconfirmed");
  assert.equal(notCountedReasonOf(UNPROVEN, p), "unproven");
  assert.equal(notCountedReasonOf(view("unsorted", "stopped_waiting"), p), "unproven");
  assert.equal(notCountedReasonOf(view("unsorted", "other"), p), "unproven");
  assert.equal(notCountedReasonOf(view("vet402", "payer_unfunded"), p), "vet402_side");
  assert.equal(notCountedReasonOf(view("pending", null), p), "settlement_unknown");
  assert.equal(notCountedReasonOf(view("unsorted", "refused_no_charge"), p), "no_charge");
  assert.equal(notCountedReasonOf({ ...view("unsorted", "settled_then_rejected", "moved"), held: "settled_4xx" }, p), "held");
  // お金が動いた not sorted の行も数えない（l1_paid_not_delivered で WARN にする）
  assert.equal(notCountedReasonOf({ ...UNPROVEN, money: "moved" }, paid500(1)), "unproven");
  assert.equal(rowViewOf(paid500(1), { method: "GET", declaredSchema: null }).money, "moved");
});

// ------------------------------------------------------------------
// 2. L2 の不一致の中身
// ------------------------------------------------------------------
const SCHEMA_REQ = { properties: { output: { properties: { example: { required: ["price"], properties: { price: {} } } } } } };
const l2 = (missing: string[], contentType = "application/json; charset=utf-8") =>
  row(1, { l2Schema: "mismatch", l2Detail: { missing, declarationHash: "d", responseHash: "r" }, contentType });

test("twit.sh 型: l2 mismatch で missing_keys が空 → WARN・l2_mismatch_unexplained、evidence は mismatch_kind unexplained と content_type", () => {
  // 2026-11-02.2: 欠けたキーの無い不一致は、理由を記録した行（2026-09-29 以降の形）だけが mismatch のまま。
  const unparseable = row(1, { l2Schema: "mismatch", l2Detail: { missing: [], declarationHash: "d", responseHash: "r", reason: "unparseable" }, contentType: "application/json; charset=utf-8" });
  const { d, facts, input } = run([unparseable], SCHEMA_REQ);
  assert.equal(facts.l2.status, "mismatch");
  assert.deepEqual(facts.l2.missing_keys, []);
  assert.equal(d.recommendation, "WARN");
  assert.ok(d.reason_codes.includes("l2_mismatch"));
  assert.ok(d.reason_codes.includes(L2_MISMATCH_UNEXPLAINED));
  const ev = l2EvidenceOf(facts, "obs", l2ContentTypeOf(input.purchases, facts));
  assert.equal(ev?.mismatch_kind, "unexplained");
  assert.equal(ev?.content_type, "application/json; charset=utf-8");
});

test("l2 mismatch で欠けたキーを記録 → BLOCK、evidence は mismatch_kind missing_keys", () => {
  const { d, facts, input } = run([l2(["price"])], SCHEMA_REQ);
  assert.equal(d.recommendation, "BLOCK");
  assert.ok(!d.reason_codes.includes(L2_MISMATCH_UNEXPLAINED));
  const ev = l2EvidenceOf(facts, "obs", l2ContentTypeOf(input.purchases, facts));
  assert.equal(ev?.mismatch_kind, "missing_keys");
  assert.deepEqual(ev?.missing_keys, ["price"]);
});

test("詳細の記録が無い旧行の mismatch（missing_keys null）も unexplained・WARN", () => {
  const { d } = run([row(1, { l2Schema: "mismatch", l2Detail: null })], SCHEMA_REQ);
  assert.equal(d.recommendation, "WARN");
  assert.ok(d.reason_codes.includes(L2_MISMATCH_UNEXPLAINED));
});

test("l2 が conform / undeclared の evidence には mismatch_kind・content_type を載せない", () => {
  const ok = run([row(1, { l2Schema: "match", l2Detail: { missing: [], declarationHash: "d", responseHash: "r" } })], SCHEMA_REQ);
  const ev = l2EvidenceOf(ok.facts, "obs", l2ContentTypeOf(ok.input.purchases, ok.facts));
  assert.equal(ok.facts.l2.status, "conform");
  assert.equal(ev && "mismatch_kind" in ev, false);
  assert.equal(ev && "content_type" in ev, false);
});

test("読み取り上限（docs と表の文）は l1-runner・l2-check の実物と一致する", () => {
  const src = readFileSync("src/lib/observatory/l1-runner.ts", "utf8");
  assert.match(src, /readBodyCappedDetailed\(paid, L1_PAID_BODY_CAP_BYTES \+ 1\)/);
  const cap = readFileSync("src/lib/observatory/l2-check.ts", "utf8");
  assert.match(cap, /export const L1_PAID_BODY_CAP_BYTES = 256 \* 1024;/);
  const doc = REASON_CODES.find((r) => r.code === L2_MISMATCH_UNEXPLAINED)!;
  assert.match(doc.meaning, /256 KiB/);
  assert.match(doc.meaning, /16,000 bytes/);
});

// 2026-09-29: 印の無い古い行（16,000 バイトで切って「全部欠けた」と記録した行）は、売り手の不一致として数えない。
const LONG_HEAD = `{"count":232,"assets":[${Array.from({ length: 40 }, (_, i) => `{"name":"A${i}","sz":5}`).join(",")}`.slice(0, 500);
const SCHEMA_TWO = { properties: { output: { properties: { example: { required: ["count", "assets"], properties: { count: {}, assets: {} } } } } } };
const legacyRow = (missing: string[], bodyHead: string) =>
  row(1, { l2Schema: "mismatch", l2Detail: { missing, declarationHash: "d", responseHash: "r" }, bodyHead, contentType: "application/json" });

test("古い行: 500 文字を超える JSON の頭で全キー欠落 → BLOCK にしない（2026-09-29.4 から L2 は not_checked・WARN。undeclared と書かない）", () => {
  assert.equal(LONG_HEAD.length, 500);
  assert.ok(LONG_HEAD.includes('"count"'), "欠けたはずのキーが先頭に見えている（本番の 34 出品の形）");
  const { d, facts } = run([legacyRow(["count", "assets"], LONG_HEAD)], SCHEMA_TWO);
  assert.equal(facts.l2.status, "not_checked");
  assert.equal(facts.l2.missing_keys, null);
  assert.equal(d.recommendation, "WARN");
  assert.ok(d.reason_codes.includes("l2_not_checked"));
  assert.ok(!d.reason_codes.includes("l2_mismatch"));
  assert.ok(!d.reason_codes.includes("l2_undeclared"), "宣言があるのに undeclared と書かない");
});

test("古い行: 欠けたキーが頭の最上位に見えない・本文の全部が手元にあって読めた行は、従来どおり BLOCK", () => {
  // agentsouk 型: 必須キーが output の下にある本物の不一致。ALLOW に落とさない。
  const SCHEMA_OUT = { properties: { output: { properties: { example: { required: ["summary", "language"], properties: { summary: {}, language: {} } } } } } };
  const nested = `{"object":"x402_result","job_id":"job_01","output":{"summary":"${"x".repeat(480)}`.slice(0, 500);
  const souk = run([legacyRow(["summary", "language"], nested)], SCHEMA_OUT);
  assert.equal(souk.d.recommendation, "BLOCK");
  assert.deepEqual(souk.facts.l2.missing_keys, ["language", "summary"]);
  const short = run([legacyRow(["assets"], '{"count":1}')], SCHEMA_TWO);
  assert.equal(short.d.recommendation, "BLOCK");
  assert.deepEqual(short.facts.l2.missing_keys, ["assets"]);
});

test("古い行: 出力の宣言が無く、切れたのか壊れていたのか区別できない長い本文 → undeclared（売り手に不一致を付けない・2026-11-02.2）", () => {
  const SCHEMA_NONE = { properties: { input: { type: "http" }, output: { type: "object" } } };
  const { d, facts } = run([legacyRow([], LONG_HEAD)], SCHEMA_NONE);
  assert.equal(facts.l2.status, "undeclared");
  assert.equal(facts.l2.missing_keys, null);
  assert.ok(!d.reason_codes.includes(L2_MISMATCH_UNEXPLAINED));
});

test("古い行: 本文の全部が手元にあって閉じていない JSON は mismatch・欠けたキーなし → WARN（l2_mismatch_unexplained）", () => {
  const { d, facts } = run([legacyRow(["count", "assets"], '{"count":1,"assets":[')], SCHEMA_TWO);
  assert.equal(facts.l2.status, "mismatch");
  assert.deepEqual(facts.l2.missing_keys, []);
  assert.equal(d.recommendation, "WARN");
  assert.ok(d.reason_codes.includes(L2_MISMATCH_UNEXPLAINED));
});

// ------------------------------------------------------------------
// 3. 理由コードの表の一致（表 ＝ docs ＝ openapi、rules の出力 ⊂ 表）
// ------------------------------------------------------------------
test("openapi の DecisionReasonCode は表と同じ語（enum）とパターン", () => {
  // 依存を足さずに読む: components.schemas の DecisionReasonCode ブロックの enum と x-vet402-patterns の 1 行ずつ。
  const spec = readFileSync("docs/openapi.yaml", "utf8");
  const start = spec.indexOf("\n    DecisionReasonCode:\n");
  assert.ok(start > 0, "DecisionReasonCode が無い");
  const next = spec.slice(start + 1).search(/\n    [A-Za-z]/);
  const block = spec.slice(start, start + 1 + next);
  const enumLine = /\n      enum: \[([^\]]*)\]/.exec(block);
  const patLine = /\n      x-vet402-patterns: (\[.*\])/.exec(block);
  assert.ok(enumLine && patLine, "enum / x-vet402-patterns が読めない");
  const specEnum = enumLine[1].split(",").map((x) => x.trim()).filter(Boolean);
  assert.deepEqual([...specEnum].sort(), [...FIXED_REASON_CODES].sort());
  assert.deepEqual(
    (JSON.parse(patLine[1]) as string[]).sort(),
    REASON_CODES.filter((r) => r.pattern).map((r) => r.pattern!.source).sort(),
  );
  assert.equal(new Set(FIXED_REASON_CODES).size, FIXED_REASON_CODES.length, "語の重複");
});

test("/docs/api は表をそのまま描く（#verdicts と #reason-codes・旧スコア帯は #score-bands）", () => {
  const src = apiDocsPageText();
  assert.match(src, /from "@\/lib\/decision\/reason-codes"/);
  assert.match(src, /REASON_CODES\.map\(/);
  assert.match(src, /<DocBodySection id="verdicts"/);
  assert.match(src, /id="reason-codes"/);
  assert.match(src, /<DocBodySection id="score-bands"/);
  assert.equal((src.match(/id="verdicts"/g) ?? []).length, 1);
  // 冒頭の認証の行（2026-09-29.3）: 判定と resolve は鍵不要
  assert.doesNotMatch(src, /Auth: <span className="text-signal">Bearer API key<\/span>/);
  assert.match(src, /TryItPanel\s+path="\/api\/v1\/resources\/[0-9a-f]{64}\/decision\?role=payer"/);
});

const SELLER_BASE: SellerFacts = {
  l0: { status: "pass", observed_at: daysAgo(0.1), dialect: "v2", fail_reason: null },
  l1: { n_delivered: 1, n_settled: 1, n_attempts: 1, n_inconclusive: 0, n_probe_error: 0, p50_ms: 1, p95_ms: 1, last_purchase_id: null, observed_at: daysAgo(1), last_attempt_at: daysAgo(1) },
  l2: { status: "undeclared", declaration_hash: null, response_hash: null, diff_hash: null, missing_keys: null, observed_at: null },
  availability_7d: 1,
  availability_30d: 1,
  offer_stability: "stable",
  payees: [],
  settlement_30d_real: 0,
  settlement_30d_raw: 0,
  settlement_30d_test: 0, settlement_30d_measurement: 0,
  unique_payers_30d_real: 0,
  wash_dominated: false,
};

test("rules.ts（payer）が出しうる語は全部、表にある", () => {
  const seen = new Set<string>();
  const l0s = ["pass", "fail", "unverified"] as const;
  const causes = [null, "single_fail", "tls", "not_probed", "no_recent_probe", "request_shape"];
  const l1s: Partial<SellerFacts["l1"]>[] = [
    { n_attempts: 0, n_delivered: 0, n_settled: 0 },
    { n_attempts: 3, n_delivered: 0, n_settled: 0 },
    { n_attempts: 3, n_delivered: 0, n_settled: 3 },
    { n_attempts: 3, n_delivered: 1, n_settled: 1 },
  ];
  const l2s: SellerFacts["l2"][] = [
    SELLER_BASE.l2,
    { ...SELLER_BASE.l2, status: "conform" },
    { ...SELLER_BASE.l2, status: "mismatch", missing_keys: [] },
    { ...SELLER_BASE.l2, status: "mismatch", missing_keys: ["a"] },
    { ...SELLER_BASE.l2, status: "not_checked" },
  ];
  const nc = [undefined, { total: 3, by: { vet402_side: 1, held: 1, no_charge: 1, unproven: 1, unconfirmed: 1, settlement_unknown: 1 } }];
  for (const l0 of l0s)
    for (const cause of causes)
      for (const l1 of l1s)
        for (const l2v of l2s)
          for (const notCounted of nc)
            for (const extra of [
              {},
              { allowWithoutL1: true, operatorBlacklist: true, dataDepth: "thin" as const, callerDialect: "v1" as const },
              { l1Timeline: { n_counted: 2, n_paid_undelivered: 1, n_paid_undelivered_since_delivery: 1, latest_counted: { at: daysAgo(1), delivered: false }, last_delivered_at: daysAgo(40), last_signed_attempt_at: daysAgo(40) } },
              { l1Timeline: { n_counted: 2, n_paid_undelivered: 2, n_paid_undelivered_since_delivery: 2, n_paid_undelivered_seller_side_since_delivery: 2, latest_counted: { at: daysAgo(1), delivered: false }, last_delivered_at: null, last_signed_attempt_at: daysAgo(1) } },
              // 2026-12-30.1: 欠けたキーが 402 の見本にあるだけ。
              { l2ExampleMismatch: true, now: new Date(L2_EXAMPLE_KEYS_RULES_ROW.effectiveAtUtc) },
              // 2026-12-08.1: お金が動いて結果を見届けていない（202・応答なし）。
              { l1Timeline: { n_counted: 1, n_paid_undelivered: 0, n_paid_undelivered_since_delivery: 0, n_paid_result_unseen_since_delivery: 1, latest_counted: { at: daysAgo(2), delivered: true }, last_delivered_at: daysAgo(2), last_signed_attempt_at: daysAgo(1) } },
            ]) {
              const f: SellerFacts = {
                ...SELLER_BASE,
                l0: { ...SELLER_BASE.l0, status: l0 },
                l1: { ...SELLER_BASE.l1, ...l1 },
                l2: l2v,
                offer_stability: "drifting",
                wash_dominated: true,
              };
              const d = decidePayer(f, {
                l0UnverifiedCause: cause,
                l1NotCounted: notCounted,
                now: NOW,
                ...extra,
              });
              for (const c of d.reason_codes) seen.add(c);
              // 窓の外だけの署名（l1_stale）
              const stale = decidePayer({ ...f, l1: { ...f.l1, n_attempts: 0, n_delivered: 0 } }, { l1Timeline: { n_counted: 0, n_paid_undelivered: 0, n_paid_undelivered_since_delivery: 0, latest_counted: null, last_delivered_at: null, last_signed_attempt_at: daysAgo(40) }, now: NOW });
              for (const c of stale.reason_codes) seen.add(c);
            }
  for (const c of decidePayer(
    { ...SELLER_BASE, l2: { ...SELLER_BASE.l2, status: "conform" } },
    { l2ConformNoRequiredKeys: true, now: NOW },
  ).reason_codes) seen.add(c);
  // 2026-12-24.3: 画像・ファイルの宣言に先頭バイトが合った conform。
  for (const c of decidePayer(
    { ...SELLER_BASE, l2: { ...SELLER_BASE.l2, status: "conform" } },
    { l2ConformBinaryMedia: true, now: NOW },
  ).reason_codes) seen.add(c);
  // 2026-11-30 A-L9: payTo の変化の 2 語。
  for (const sig of [
    { unverified: true, declared: false },
    { unverified: false, declared: true },
  ]) {
    for (const c of decidePayer(SELLER_BASE, {
      now: NOW,
      paytoChange: { ...sig, previousPayTo: "0xa", currentPayTo: "0xb", network: null },
    }).reason_codes) seen.add(c);
  }
  const missing = [...seen].filter((c) => reasonCodeDocOf(c) === null);
  assert.deepEqual(missing, [], `表に無い語: ${missing.join(", ")}`);
  // 表の payer の語は、どれも実際に出る（死んだ行を載せない）。パターンは代表で確かめる。
  const payerFixed = REASON_CODES.filter((r) => !r.pattern && r.role !== "payee").map((r) => r.code);
  // J4 (2026-11-17): seller_refunded_failures は decide.ts の返金読み取りが付ける（rules.ts 外）。
  // 2026-12-30.2: network_not_delivered は答えを組み立てる所（answer-summary/network-cap.ts）が付ける。下で実際に付く事を見る。
  const capped = withNetworkCap({ recommendation: "ALLOW", reason_codes: [], reasons: [] }, { terms: null, deliveredHere: false, other: {} as never }, "eip155:42220", NAMED_NETWORK_RULES_ROW.effectiveAtUtc);
  assert.deepEqual(capped.reason_codes, ["network_not_delivered"]);
  const rulesExternalPayer = new Set(["seller_refunded_failures", "network_not_delivered", "pay_to_on_public_sanctions_list"]);
  const neverSeen = payerFixed.filter((c) => !seen.has(c) && !rulesExternalPayer.has(c));
  assert.deepEqual(neverSeen, [], `表にあるが出ない語: ${neverSeen.join(", ")}`);
});

test("rules.ts（payee）が出しうる語は全部、表にある", () => {
  const base: BuyerFacts = {
    settled_count_30d: 12,
    unique_payees_30d: 4,
    short_interval_payment_rate: 0.05,
    retry_burst_rate: 0.05,
    sybil: { multi_agent_owner: false, shared_funder: false, cluster_id: null, unavailable: [] },
    erc8004: { agent_id: null, feedback_with_payment_proof_ratio: null },
    first_seen: "2026-07-01T00:00:00Z",
    last_seen: "2026-09-01T00:00:00Z",
  };
  const seen = new Set<string>();
  const variants: BuyerFacts[] = [
    base,
    { ...base, erc8004: { agent_id: "1", feedback_with_payment_proof_ratio: null } },
    { ...base, settled_count_30d: 1, first_seen: daysAgo(1), sybil: { ...base.sybil, shared_funder: true } },
    { ...base, sybil: { multi_agent_owner: true, shared_funder: true, cluster_id: "c", unavailable: ["settlements", "funder_index", "erc8004"] }, short_interval_payment_rate: 0.9, retry_burst_rate: 0.9 },
  ];
  for (const v of variants) for (const bl of [false, true]) for (const c of decidePayee(v, { now: NOW, operatorBlacklist: bl }).reason_codes) seen.add(c);
  const missing = [...seen].filter((c) => reasonCodeDocOf(c) === null);
  assert.deepEqual(missing, [], `表に無い語: ${missing.join(", ")}`);
  const payeeFixed = REASON_CODES.filter((r) => !r.pattern && !r.retired && r.role === "payee").map((r) => r.code);
  assert.deepEqual(payeeFixed.filter((c) => !seen.has(c)), []);
});

test("表の効果の語は判定と食い違わない（BLOCK の語は単独で BLOCK、WARN の語は BLOCK にしない）", () => {
  const ok = { ...SELLER_BASE };
  // l2_mismatch_unexplained は WARN（BLOCK ではない）
  const un = decidePayer({ ...ok, l2: { ...ok.l2, status: "mismatch", missing_keys: [] } }, { now: NOW });
  assert.equal(un.recommendation, "WARN");
  assert.equal(reasonCodeDocOf(L2_MISMATCH_UNEXPLAINED)?.effect, "WARN");
  // l1_never_delivered は WARN
  const nd = decidePayer({ ...ok, l1: { ...ok.l1, n_delivered: 0, n_settled: 0, n_attempts: 5 } }, { now: NOW });
  assert.equal(nd.recommendation, "WARN");
  assert.equal(reasonCodeDocOf("l1_never_delivered")?.effect, "WARN");
  // wash_dominated・l0_fail・operator_blacklist は BLOCK
  for (const [f, o, code] of [
    [{ ...ok, wash_dominated: true }, {}, "wash_dominated"],
    [{ ...ok, l0: { ...ok.l0, status: "fail" as const } }, {}, "l0_fail"],
    [ok, { operatorBlacklist: true }, "operator_blacklist"],
  ] as const) {
    assert.equal(decidePayer(f, { now: NOW, ...o }).recommendation, "BLOCK", code);
    assert.equal(reasonCodeDocOf(code)?.effect, "BLOCK");
  }
});
