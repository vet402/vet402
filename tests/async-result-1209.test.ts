// ============================================================
// 規則 2026-12-09.1（202 の結果）の純関数の試験。
//   1. 取りに行った結果は、本文に status などの状態の語以外の中身があるときだけ届いた（`{"status":"done"}` だけは届いていない）
//   2. 届いた結果の本文に L2 を当て、判定の L2 はその行を読む（2026-12-08.2 のときに届いた行は読まない）
//   3. オーナー決定 12/09: vet402 が追いかけて final の failed・gone と確かめた 202（印 meta.asyncFinal）は売り手の側の候補。
//      確定は別の UTC 日に 2 回。印の無い行（追いかけられなかった・途中で止まった・盲検）は今までどおり数えない。
// 印を付ける SQL（盲検・final・発効）の試験は tests/async-result-1209.pg.test.ts。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  asyncAnswerHasContent,
  asyncResultL2Of,
  classifyAsyncAnswer,
  fetchAsyncResult,
  nextAsyncMeta,
  runAsyncResultFollow,
} from "@/lib/observatory/async-result-follow";
import { asyncMetaDeliveredSql, asyncMetaFinalFailureSql } from "@/lib/observatory/delivery";
import {
  ASYNC_RESULT_CONTENT_RULES_ROW,
  ASYNC_RESULT_RULES_ROW,
  DECISION_RULES_VERSION_SCHEDULE,
  CELO_ACCEPT_VERDICT_RULES_ROW,
  L2_CATALOG_SIBLING_SHADOW_RULES_ROW,
  rulesVersionAt,
} from "@/lib/decision/rules-version";
import { ASYNC_RESULT_CONTENT_RULE_TEXT, decisionRulesTextAt } from "@/lib/decision/rules-text";
import {
  assembleSellerFacts,
  isL2ReadableDelivery,
  l0UnverifiedCauseOf,
  l1NotCountedOf,
  l1TimelineOf,
  type ProbeInput,
  type PurchaseInput,
  type SellerFactsInput,
} from "@/lib/decision/seller-facts";
import { decidePayer, type PayerOptions } from "@/lib/decision/rules";
import { buildRecordSides, recordRowKey } from "@/lib/sellers/board";
import { classifySellerRow, isAsyncFinalFailure, sellerCandidateDay, sellerFailureDayOf, SIGNED_ROW_STATUSES, type SellerRowFacts } from "@/lib/sellers/fix-modes";

const RES = "https://shop.example-seller.com/v1/tool";
const PUBLIC_DNS = async () => [{ address: "93.184.216.34", family: 4 }];
const j = (o: unknown) => ({ httpStatus: 200, contentType: "application/json", bytes: 100, text: JSON.stringify(o) });

// ------------------------------------------------------------
// 1. 中身の関所
// ------------------------------------------------------------

test("要件1: 完了の語だけの答え（status・id・時刻・結果の URL だけ）は届いたにしない", () => {
  for (const o of [
    { status: "done" },
    { status: "completed", job_id: "x" },
    { status: "complete", deliverable: {} },
    { job: { id: "x", status: "succeeded" } },
    { status: "done", result: "done" },
    { status: "done", result: null, created_at: "2026-12-09T00:00:00Z", poll_url: "https://x/y", message: "ok" },
    { state: "finished", data: { status: "finished", items: [] } },
  ]) {
    assert.equal(classifyAsyncAnswer(j(o)), "unknown", JSON.stringify(o));
    assert.equal(asyncAnswerHasContent({ text: JSON.stringify(o) }), false, JSON.stringify(o));
  }
});

test("要件1: 状態の語以外の中身があれば届いた", () => {
  for (const o of [
    { status: "done", result: "the answer" },
    { status: "completed", output: { text: "hi" } },
    { job: { id: "x", status: "succeeded", result: [1] } },
    { status: "complete", count: 0 },
    { state: "finished", data: { status: "finished", items: [{ id: "a", name: "b" }] } },
  ]) {
    assert.equal(classifyAsyncAnswer(j(o)), "delivered", JSON.stringify(o));
  }
  // 上限で切れた JSON: 最上位に状態の鍵以外の鍵が見えれば中身あり、状態の鍵だけなら無し
  assert.equal(classifyAsyncAnswer({ httpStatus: 200, contentType: "application/json", bytes: 262144, text: '{"status": "complete", "output": "aaaa', truncated: true }), "delivered");
  assert.equal(classifyAsyncAnswer({ httpStatus: 200, contentType: "application/json", bytes: 262144, text: '{"status": "complete", "id": "aaaa', truncated: true }), "unknown");
});

test("要件1: 中身の無い完了は final にせず、印 hasContent=false を残す。中身のある完了は hasContent=true", async () => {
  const empty = await fetchAsyncResult("https://shop.example-seller.com/jobs/1", {
    resourceUrl: RES,
    blind: false,
    resolve: PUBLIC_DNS,
    fetchImpl: async () => new Response('{"status":"done"}', { status: 200, headers: { "content-type": "application/json" } }),
  });
  assert.equal(empty.outcome, "unknown");
  const m = nextAsyncMeta(null, new Date("2026-12-10T00:00:00Z"), empty);
  assert.equal(m.delivered, false);
  assert.equal(m.final, false);
  assert.equal(m.hasContent, false);
  const full = await fetchAsyncResult("https://shop.example-seller.com/jobs/1", {
    resourceUrl: RES,
    blind: false,
    resolve: PUBLIC_DNS,
    fetchImpl: async () => new Response('{"status":"done","answer":42}', { status: 200, headers: { "content-type": "application/json" } }),
  });
  assert.equal(full.outcome, "delivered");
  const m2 = nextAsyncMeta(null, new Date("2026-12-10T00:00:00Z"), full);
  assert.equal(m2.delivered, true);
  assert.equal(m2.hasContent, true);
});

test("要件1: SQL は 2026-12-09.1 の発効より後の fetchedAt に hasContent=true を求め、発効より前の行は変えない", () => {
  const q = asyncMetaDeliveredSql("pu");
  assert.match(q, /pu\.raw_response_meta->'asyncResult'->>'hasContent'\) = 'true'/);
  assert.ok(q.includes(`< '${ASYNC_RESULT_CONTENT_RULES_ROW.effectiveAtUtc}'::timestamptz OR`), q);
  assert.ok(q.includes(`>= '${ASYNC_RESULT_RULES_ROW.effectiveAtUtc}'::timestamptz`), q);
});

test("要件1: 版 2026-12-09.1 は発効から。直前は 2026-12-08.2。規則の文の 1 文も発効から", () => {
  const eff = Date.parse(ASYNC_RESULT_CONTENT_RULES_ROW.effectiveAtUtc);
  assert.equal(ASYNC_RESULT_CONTENT_RULES_ROW.version, "2026-12-09.1");
  assert.equal(rulesVersionAt(new Date(eff - 1)), ASYNC_RESULT_RULES_ROW.version);
  assert.equal(rulesVersionAt(new Date(eff)), "2026-12-09.1");
  assert.equal(DECISION_RULES_VERSION_SCHEDULE.at(-1)?.version, CELO_ACCEPT_VERDICT_RULES_ROW.version);
  assert.ok(!decisionRulesTextAt(new Date(eff - 1)).includes(ASYNC_RESULT_CONTENT_RULE_TEXT));
  assert.ok(decisionRulesTextAt(new Date(eff)).includes(ASYNC_RESULT_CONTENT_RULE_TEXT));
  // 公開の文の書き方: we / our / us・em dash・セミコロンを使わない
  assert.doesNotMatch(ASYNC_RESULT_CONTENT_RULE_TEXT, /\b(we|our|us)\b|—|;/i);
});

// ------------------------------------------------------------
// 2. L2 を結果の本文に当てる
// ------------------------------------------------------------

/** カタログの形（properties.output.properties.example が JSON Schema の文書）。 */
const DECLARED = { properties: { output: { properties: { example: { type: "object", required: ["answer"], properties: { answer: { type: "string" } } } } } } };

test("要件1(L2)・監査 4 回目: 届いた結果の本文に宣言を当てる（揃えば match・包みを 1 段開いて揃えば match・合わなければ BLOCK に使わない not_checked）", async () => {
  assert.equal(asyncResultL2Of(DECLARED, '{"status":"done","answer":"x"}', "application/json", false).status, "match");
  const mis = asyncResultL2Of(DECLARED, '{"status":"done","other":"x"}', "application/json", false);
  assert.equal(mis.status, "not_checked", "取りに行った結果だけで mismatch（BLOCK）にしない");
  assert.equal(mis.detail.reason, "async_result_shape_unverified");
  assert.deepEqual(mis.detail.missing, ["answer"]);
  for (const box of ["result", "data", "output", "job"]) {
    const w = asyncResultL2Of(DECLARED, `{"status":"completed","job_id":"j1","${box}":{"answer":"hi"}}`, "application/json", false);
    assert.equal(w.status, "match", `包み ${box}`);
  }
  assert.equal(asyncResultL2Of(DECLARED, '{"status":"done","answer":"x', "application/json", true).status, "not_checked");
  const r = await fetchAsyncResult("https://shop.example-seller.com/jobs/1", {
    resourceUrl: RES,
    blind: false,
    resolve: PUBLIC_DNS,
    declaredSchema: DECLARED,
    fetchImpl: async () => new Response('{"status":"done","other":1}', { status: 200, headers: { "content-type": "application/json" } }),
  });
  assert.equal(r.outcome, "delivered");
  assert.equal(r.l2?.status, "not_checked");
  assert.equal(nextAsyncMeta(null, new Date("2026-12-10T00:00:00Z"), r).l2Status, "not_checked");
  // 届いていない答えには L2 を当てない
  const p = await fetchAsyncResult("https://shop.example-seller.com/jobs/1", {
    resourceUrl: RES,
    blind: false,
    resolve: PUBLIC_DNS,
    declaredSchema: DECLARED,
    fetchImpl: async () => new Response('{"status":"processing"}', { status: 200, headers: { "content-type": "application/json" } }),
  });
  assert.equal(p.l2, null);
});

test("要件1(L2): 届いた行の UPDATE は l2_schema と raw_response_meta.l2 も書く（購入が書いた not_checked のときだけ）", async () => {
  const queries: string[] = [];
  let n = 0;
  const db = {
    execute: async (q: { queryChunks?: unknown[] }) => {
      n++;
      if (n === 1) return { rows: [{ enabled: true }] };
      queries.push(JSON.stringify(q));
      return { rows: [] };
    },
  };
  await runAsyncResultFollow({
    db: db as never,
    now: () => new Date("2026-12-10T12:00:00Z"),
    resolve: PUBLIC_DNS,
    fetchImpl: async () => new Response('{"status":"done","answer":"x"}', { status: 200, headers: { "content-type": "application/json" } }),
    loadRows: async () => [
      { id: "11111111-1111-1111-1111-111111111111", resourceUrl: RES, bodyHead: '{"poll_url":"/jobs/1"}', blind: false, automatedAccessProhibited: false, prev: null, declaredSchema: DECLARED },
    ],
  });
  assert.equal(queries.length, 1);
  assert.match(queries[0], /l2_schema = CASE WHEN \(l2_schema IS NULL OR l2_schema = 'not_checked'\)/);
  assert.match(queries[0], /"match"/);
});

function p202(over: Partial<PurchaseInput>): PurchaseInput {
  return {
    attemptedAt: "2026-12-09T10:00:00Z",
    status: "settled",
    latencyMs: 100,
    httpStatusPaid: 202,
    payloadNonEmpty: true,
    l2Schema: "not_checked",
    txHash: "0x" + "1".repeat(64),
    network: "eip155:8453",
    ...over,
  };
}

test("要件1(L2): 判定の L2 は、結果に L2 を当てた届いた 202 を読み、2026-12-08.2 のときの届いた 202（l2 なし）は読まない", () => {
  const detail = { missing: ["answer"], declarationHash: "a".repeat(64), responseHash: "b".repeat(64), reason: "missing_keys" as const };
  assert.equal(isL2ReadableDelivery(p202({ asyncResultDelivered: true, l2Schema: "mismatch", l2Detail: detail })), true);
  assert.equal(isL2ReadableDelivery(p202({ asyncResultDelivered: true, l2Detail: null })), false);
  assert.equal(isL2ReadableDelivery(p202({ asyncResultDelivered: false, l2Detail: detail })), false);
  assert.equal(isL2ReadableDelivery({ ...p202({}), httpStatusPaid: 200, l2Schema: "match" }), true);
});

// ------------------------------------------------------------
// 3. 追いかけて final の failed・gone（オーナー決定 12/09）
// ------------------------------------------------------------

const TX = (i: number) => `0x${String(i).repeat(64)}`.slice(0, 66);

/** vet402 に落ち度が無いと示せる 202 の行（署名・条件の記録・関門の後の資金・入力の記録）。 */
function settled202(p: Partial<SellerRowFacts>): SellerRowFacts {
  return {
    endpointId: "e1",
    status: "settled",
    httpStatusPaid: 202,
    txHash: TX(7),
    attemptedAt: "2026-12-09T12:00:00Z",
    network: "eip155:8453",
    method: "GET",
    meta: { requestBody: "none", requestQuery: "empty" },
    schema: null,
    unpaidStatus: 402,
    selection: null,
    verifyReason: null,
    amountUnits: "10000",
    payTo: `0x${"11".repeat(20)}`,
    asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    payer: "0xc9c7b38c0942914fc8ea12063bc92dcd3b581670",
    declaresHeaders: false,
    pathTemplate: false,
    listingMaxTimeoutSeconds: 20,
    payloadNonEmpty: true,
    ...p,
  };
}

test("決定 12/09（gone は監査 3〜5 回目で外した）: gone の印は数えない", () => {
  const r = settled202({ meta: { requestBody: "none", requestQuery: "empty", asyncFinal: "gone", asyncFinalAt: "2026-12-09T18:00:00.000Z" } });
  assert.equal(isAsyncFinalFailure(r), false);
});

test("決定 12/09: 追いかけて final の failed と確かめた 202 は売り手の側の候補。別の UTC 日に 2 回で確定、1 回は once", () => {
  for (const outcome of ["failed"]) {
    const r = settled202({ meta: { requestBody: "none", requestQuery: "empty", asyncFinal: outcome, asyncFinalAt: "2026-12-09T18:00:00.000Z" } });
    assert.equal(isAsyncFinalFailure(r), true);
    const once = classifySellerRow(r);
    assert.equal(once.mode?.key, "async_result_failed_once", outcome);
    assert.equal(once.bucket, "unsorted");
    const two = classifySellerRow(r, { sellerFailureDays: ["2026-12-08"] });
    assert.equal(two.bucket, "seller", outcome);
    assert.equal(two.mode?.key, "async_result_failed");
    assert.equal(two.confirmedSeller, true);
  }
});

test("決定 12/09: 印の無い 202（追いかけられなかった・途中で止まった・盲検は読み手の SQL が印を付けない）は今までどおり数えない", () => {
  for (const meta of [
    { requestBody: "none", requestQuery: "empty" },
    { requestBody: "none", requestQuery: "empty", asyncFinal: "pending" },
    { requestBody: "none", requestQuery: "empty", asyncFinal: "unreachable" },
    { requestBody: "none", requestQuery: "empty", asyncFinal: "refused" },
  ]) {
    const c = classifySellerRow(settled202({ meta }), { sellerFailureDays: ["2026-12-07", "2026-12-08"] });
    assert.equal(c.mode?.key, "accepted_not_delivered", JSON.stringify(meta));
    assert.equal(c.confirmedSeller, false);
  }
});

test("決定 12/09: 印があっても vet402 に落ち度が無いと示せない行（入力の記録なし・条件の記録なし）は売り手に数えない", () => {
  const noInput = settled202({ meta: { requestBody: "none", asyncFinal: "failed", asyncFinalAt: "2026-12-09T18:00:00.000Z" } });
  assert.equal(classifySellerRow(noInput, { sellerFailureDays: ["2026-12-08"] }).mode?.key, "accepted_not_delivered");
  const noTerms = settled202({ amountUnits: null, meta: { requestBody: "none", requestQuery: "empty", asyncFinal: "gone", asyncFinalAt: "2026-12-09T18:00:00.000Z" } });
  assert.equal(classifySellerRow(noTerms, { sellerFailureDays: ["2026-12-08"] }).mode?.key, "accepted_not_delivered");
  // 202 でない行・settled でない行には印が効かない
  const at = "2026-12-09T18:00:00.000Z";
  assert.equal(isAsyncFinalFailure({ status: "settled", httpStatusPaid: 200, meta: { asyncFinal: "failed", asyncFinalAt: at } }), false);
  assert.equal(isAsyncFinalFailure({ status: "settle_failed", httpStatusPaid: 202, meta: { asyncFinal: "failed", asyncFinalAt: at } }), false);
  // 時刻の無い・読めない印は日を決められないので数えない
  assert.equal(isAsyncFinalFailure({ status: "settled", httpStatusPaid: 202, meta: { asyncFinal: "failed" } }), false);
  assert.equal(isAsyncFinalFailure({ status: "settled", httpStatusPaid: 202, meta: { asyncFinal: "failed", asyncFinalAt: "yesterday" } }), false);
});

test("決定 12/09（証明の監査で gone を外した）: SQL の印は盲検でない・final・発効以後に買った行・failed だけ", () => {
  const q = asyncMetaFinalFailureSql("pu");
  assert.match(q, /pu\.blind_until IS NULL/);
  assert.match(q, /->>'final'\) = 'true'/);
  assert.match(q, /->>'outcome'\) = 'failed' AND \(pu\.raw_response_meta->'asyncResult'->>'failedRule'\) = '2'\), false\)$/);
  assert.equal(q.includes("'gone'"), false, "gone（404・410）は数えない");
  assert.ok(q.includes(`pu.attempted_at >= '${ASYNC_RESULT_CONTENT_RULES_ROW.effectiveAtUtc}'::timestamptz`), "発効以後に買った行だけ");
  assert.ok(q.includes(`>= '${ASYNC_RESULT_CONTENT_RULES_ROW.effectiveAtUtc}'::timestamptz ELSE false END`));
  assert.match(q, /pu\.http_status_paid = 202/);
});

test("監査 2 回目: nextAsyncMeta は pending を見ていない 404 をすぐ final（印の材料なし）、見ていた行は別の時刻に 2 回続いて final", () => {
  const t0 = Date.parse("2026-12-10T00:00:00.000Z");
  const at = (h: number) => new Date(t0 + h * 3_600_000);
  const g = { outcome: "gone" as const, httpStatus: 404, bytes: 0, contentType: null };
  const p = { outcome: "pending" as const, httpStatus: 202, bytes: 10, contentType: null };
  // pending を見ないままの 404: final・sawPending false（SQL が数えない）
  const cold = nextAsyncMeta(null, at(0), g);
  assert.equal(cold.final, true);
  assert.equal(cold.sawPending, false);
  assert.equal(cold.goneStreak, 1);
  // pending → 404 → 404（別の時刻）
  const m1 = nextAsyncMeta(null, at(0), p);
  assert.equal(m1.sawPending, true);
  assert.equal(m1.goneStreak, 0);
  const m2 = nextAsyncMeta(m1, at(6), g);
  assert.equal(m2.final, false, "pending の後の 1 回目の 404 では止めない");
  assert.equal(m2.goneStreak, 1);
  assert.equal(m2.goneFirstAt, at(6).toISOString());
  const m3 = nextAsyncMeta(m2, at(12), g);
  assert.equal(m3.final, true);
  assert.equal(m3.goneStreak, 2);
  assert.equal(m3.goneFirstAt, at(6).toISOString());
  assert.equal(m3.fetchedAt, at(12).toISOString());
  // 404 の間に pending が挟まれば数え直す
  const r1 = nextAsyncMeta(nextAsyncMeta(m2, at(12), p), at(18), g);
  assert.equal(r1.final, false);
  assert.equal(r1.goneStreak, 1);
  assert.equal(r1.goneFirstAt, at(18).toISOString());
});

test("監査 2 回目: async_result_failed の 2 回確定の日は final を確かめた日（asyncFinalAt）。買った日ではない", () => {
  // 同じ日に買った 2 行でも、確かめた日が別なら 2 日。買った日が別でも確かめた日が同じなら 1 日。
  const r = settled202({ attemptedAt: "2026-12-09T01:00:00Z", meta: { requestBody: "none", requestQuery: "empty", asyncFinal: "failed", asyncFinalAt: "2026-12-11T03:00:00.000Z" } });
  assert.equal(sellerFailureDayOf(r, "async_result_failed"), "2026-12-11");
  assert.equal(sellerCandidateDay(r), "2026-12-11", "readSellerFailureDays が集める候補の日も確かめた日");
  const sameFetchDay = classifySellerRow(r, { sellerFailureDays: ["2026-12-11"] });
  assert.equal(sameFetchDay.confirmedSeller, false, "確かめた日が同じなら 1 日");
  const otherFetchDay = classifySellerRow(r, { sellerFailureDays: ["2026-12-09"] });
  assert.equal(otherFetchDay.confirmedSeller, true, "確かめた日が別なら 2 日");
  // 他の種類の失敗は今までどおり買った日
  assert.equal(sellerFailureDayOf(r, "server_error_paid"), "2026-12-09");
});

// 判定（BLOCK）まで: tests/l1-async-result-follow.test.ts と同じ本番の写しと組み立て
type FixtureRow = { facts: SellerRowFacts; l2Schema: string | null; latencyMs: number | null; l2Detail?: unknown; bodyHead?: string | null; contentType?: string | null };
type Fixture = {
  endpoint: { method: string | null; declared_schema: unknown; declared_input: unknown };
  probes: { probedAt: string; verdict: string; dialect: string | null; failReason: string | null }[];
  rows: FixtureRow[];
};
const FIX = JSON.parse(readFileSync(join(process.cwd(), "tests/fixtures/r7-decision-sellers.json"), "utf8")) as { fetchedAt: string; fixtures: (Fixture & { endpoint: { url: string } })[] };
const NOW = Date.parse(FIX.fetchedAt);
const m2m = FIX.fixtures.find((x) => x.endpoint.url === "https://api.m2msentinel.com/v1/dex/metrics")!;
const deliveredRow = m2m.rows.find((r) => r.facts.httpStatusPaid === 200 && r.facts.payloadNonEmpty)!;

function decisionWith(asyncFinal: string | null, days: number[]) {
  const extra: FixtureRow[] = days.map((d, i) => ({
    ...deliveredRow,
    l2Schema: "not_checked",
    l2Detail: null,
    bodyHead: '{"status":"processing","poll_url":"/jobs/1"}',
    facts: {
      ...deliveredRow.facts,
      attemptedAt: new Date(NOW - d * 86_400_000).toISOString(),
      status: "settled",
      httpStatusPaid: 202,
      payloadNonEmpty: true,
      txHash: "0x" + String(i + 4).repeat(64),
      meta: {
        requestBody: "none",
        requestQuery: "empty",
        paidTimeoutMs: 20000,
        ...(asyncFinal ? { asyncFinal, asyncFinalAt: new Date(NOW - d * 86_400_000).toISOString() } : {}),
      },
    },
  }));
  const rows = [...extra, ...m2m.rows];
  const facts = rows.map((r) => r.facts);
  const sides = buildRecordSides(facts, NOW);
  const windowStart = NOW - 30 * 86_400_000;
  const purchases: PurchaseInput[] = rows
    .filter((r) => Date.parse(r.facts.attemptedAt) > windowStart)
    .sort((a, b) => b.facts.attemptedAt.localeCompare(a.facts.attemptedAt))
    .map((r) => {
      const shown = sides.rows.get(recordRowKey(r.facts.attemptedAt, r.facts.status, r.facts.txHash));
      return {
        attemptedAt: r.facts.attemptedAt,
        status: r.facts.status,
        latencyMs: r.latencyMs,
        httpStatusPaid: r.facts.httpStatusPaid,
        payloadNonEmpty: r.facts.payloadNonEmpty ?? null,
        l2Schema: r.l2Schema,
        l2Detail: (r.l2Detail as PurchaseInput["l2Detail"]) ?? null,
        bodyHead: r.bodyHead ?? null,
        contentType: r.contentType ?? null,
        txHash: r.facts.txHash,
        network: r.facts.network,
        requestMeta: r.facts.meta,
        amountUnits: r.facts.amountUnits ?? null,
        payer: r.facts.payer ?? null,
        settlementConfirmed: r.facts.settlementConfirmed ?? null,
        authNonce: r.facts.authNonce ?? null,
        asyncResultDelivered: false,
        sellerView: shown ? { bucket: shown.bucket, modeKey: shown.mode?.key ?? null, held: shown.held, money: shown.money, delivered: shown.bucket === "delivered" } : null,
      };
    });
  const probes: ProbeInput[] = m2m.probes.map((p) => ({ ...p, priceAmount: "declared", priceAsset: null, payTo: "declared" }));
  const signed = rows.filter((r) => SIGNED_ROW_STATUSES.has(r.facts.status)).map((r) => r.facts.attemptedAt).sort();
  const input: SellerFactsInput = {
    probes,
    purchases,
    settlements30d: { raw: 0, real: 0, test: 0, uniquePayersReal: 0 },
    payees: [],
    declaredSchema: m2m.endpoint.declared_schema ?? null,
    method: m2m.endpoint.method,
    declaredInput: m2m.endpoint.declared_input ?? null,
    lastAttemptAt: purchases[0]?.attemptedAt ?? null,
    lastSignedAttemptAt: signed.at(-1) ?? null,
    lastDeliveredAt: null,
  };
  const factsOut = assembleSellerFacts(input);
  const options: PayerOptions = {
    l1NotCounted: l1NotCountedOf(input, NOW),
    l0UnverifiedCause: l0UnverifiedCauseOf(probes),
    l1Timeline: l1TimelineOf(input, NOW),
    now: new Date(NOW),
  };
  return { d: decidePayer(factsOut, options), timeline: options.l1Timeline!, sides, extraKeys: extra.map((r) => recordRowKey(r.facts.attemptedAt, r.facts.status, r.facts.txHash)) };
}

test("決定 12/09: 確定した final の失敗が 2 回で BLOCK（l1_paid_not_delivered）。印の無い 202 は WARN（l1_paid_result_unseen）のまま", () => {
  const block = decisionWith("failed", [2, 1]);
  for (const k of block.extraKeys) assert.equal(block.sides.rows.get(k)?.mode?.key, "async_result_failed", "前提: 2 日の失敗は売り手の側（確定）");
  assert.equal(block.d.recommendation, "BLOCK", block.d.reason_codes.join(","));
  assert.ok(block.d.reason_codes.includes("l1_paid_not_delivered"));
  assert.equal(block.timeline.n_paid_undelivered_seller_side_since_delivery, 2);

  const once = decisionWith("gone", [1]);
  assert.notEqual(once.d.recommendation, "BLOCK", "1 回だけは確定しない");
  assert.equal(once.timeline.n_paid_undelivered_seller_side_since_delivery, 0);

  const unseen = decisionWith(null, [2, 1]);
  assert.equal(unseen.d.recommendation, "WARN", unseen.d.reason_codes.join(","));
  assert.ok(unseen.d.reason_codes.includes("l1_paid_result_unseen"));
  assert.ok(!unseen.d.reason_codes.includes("l1_paid_not_delivered"));
  assert.equal(unseen.timeline.n_paid_undelivered_seller_side_since_delivery, 0);
});

test("監査 4 回目: expired・error・not found の答えは gone（売り手の失敗に数えない）、failed・cancelled だけが failed（rejected は監査 5 回目で外した）", () => {
  const ans = (body: string) => classifyAsyncAnswer({ httpStatus: 200, contentType: "application/json", bytes: body.length, text: body });
  for (const w of ["expired", "error", "errored", "timeout", "timed_out", "not_found"]) assert.equal(ans(`{"status":"${w}"}`), "gone", w);
  assert.equal(ans('{"status":"error","message":"job not found"}'), "gone");
  for (const w of ["failed", "failure", "cancelled", "canceled"]) assert.equal(ans(`{"status":"${w}"}`), "failed", w);
  assert.equal(ans('{"job":{"status":"expired"}}'), "gone");
});

test("監査 5 回目: 売り手の失敗に数える failed は、最上位の status で、理由・識別子・時刻のほかに中身が無い答えだけ", () => {
  const ans = (body: string) => classifyAsyncAnswer({ httpStatus: 200, contentType: "application/json", bytes: body.length, text: body });
  assert.equal(ans('{"status":"failed"}'), "failed");
  assert.equal(ans('{"status":"failed","error":"out of memory","job_id":"j1","failed_at":"2026-12-10T00:00:00Z"}'), "failed");
  assert.equal(ans('{"status":"cancelled","reason":"timeout"}'), "failed");
  // その分野の答え（照合の結果）は数えない
  assert.equal(ans('{"status":"failed","result":{"check":"sanctions","matched":true}}'), "unknown");
  assert.equal(ans('{"data":{"status":"rejected","score":0.1}}'), "unknown");
  assert.equal(ans('{"data":{"status":"failed"}}'), "unknown", "入れ物の中の failed は数えない");
  assert.equal(ans('{"status":"rejected"}'), "unknown", "rejected は失敗の語に入れない");
});

test("監査 5 回目: 包みを開いても合わなかった 202（async_result_shape_unverified）は L2 の材料にしない", async () => {
  const { isL2ReadableDelivery } = await import("@/lib/decision/seller-facts");
  const base = { status: "settled", httpStatusPaid: 202, asyncResultDelivered: true, payloadNonEmpty: true } as never as Parameters<typeof isL2ReadableDelivery>[0];
  const ok = { ...(base as object), l2Detail: { missing: [], declarationHash: "h", responseHash: "r", reason: null } } as never;
  const unv = { ...(base as object), l2Detail: { missing: ["answer"], declarationHash: "h", responseHash: "r", reason: "async_result_shape_unverified" } } as never;
  assert.equal(isL2ReadableDelivery(unv), false);
  assert.equal(isL2ReadableDelivery(ok), true, "理由の無い行は読む（除外は理由だけで決まる）");
});

test("監査 5 回目: failed の印は今の分け方の版（failedRule 2）が付いた行だけ。SQL と書き手の版が一致する", async () => {
  const { ASYNC_FAILED_RULE } = await import("@/lib/observatory/async-result-follow");
  assert.equal(ASYNC_FAILED_RULE, 2);
  assert.ok(asyncMetaFinalFailureSql("pu").includes(`->>'failedRule') = '${ASYNC_FAILED_RULE}'`));
  const m = nextAsyncMeta(null, new Date("2026-12-10T00:00:00Z"), { outcome: "failed", httpStatus: 200, bytes: 20, contentType: "application/json" });
  assert.equal(m.failedRule, ASYNC_FAILED_RULE);
  const g = nextAsyncMeta(null, new Date("2026-12-10T00:00:00Z"), { outcome: "gone", httpStatus: 404, bytes: 0, contentType: null });
  assert.equal("failedRule" in g, false);
});

test("監査 6 回目: 新しいコードは hasContent の鍵を必ず書く（鍵の無い行＝配備前の古い行として前の規則で読むため）", () => {
  for (const outcome of ["delivered", "pending", "unknown", "failed", "gone", "error", "refused"] as const) {
    const m = nextAsyncMeta(null, new Date("2026-12-10T00:00:00Z"), { outcome, httpStatus: 200, bytes: 10, contentType: "application/json" });
    assert.equal(typeof m.hasContent, "boolean", outcome);
  }
  assert.match(asyncMetaDeliveredSql("pu"), /pu\.raw_response_meta->'asyncResult'->'hasContent'\) IS NULL OR/);
});
