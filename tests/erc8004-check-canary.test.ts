// ERC-8004 check canary — pure rules and workflow wiring.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { keccak256, toBytes } from "viem";
import {
  SECTION_A_ROWS,
  buildErc8004CanaryReport,
  answerKind,
  classifySectionB,
  evaluateSectionBStatus,
  type FetchOutcome,
  isBaseChainName,
  type ApiCheckBody,
  type TxRead,
  type UriBytes,
  evaluateSectionARow,
  falseAlarmFeedbackHashMismatch,
  falseAlarmTxFailed,
  falseAlarmTxNotFound,
  formatSummaryLine,
  hashFeedbackBytes,
  hashMatchesFeedbackHash,
  isZeroFeedbackHash,
  openDataUriBytes,
  parseDataFeedbackUri,
  type SectionAResult,
} from "@/lib/surface-canary/erc8004";

const ZERO = `0x${"00".repeat(32)}`;

test("section A — 設計表の件数", () => {
  assert.equal(SECTION_A_ROWS.length, 8);
});

for (const row of SECTION_A_ROWS) {
  test(`section A — ${row.label}`, () => {
    if (row.expect.kind === "http404") {
      const pass = evaluateSectionARow(row, { status: 404, body: { error: "feedback_not_found" } });
      assert.equal(pass.tone, "pass");
      const bad = evaluateSectionARow(row, { status: 200, body: { verdict: "verified" } });
      assert.equal(bad.tone, "red");
      return;
    }
    const pass = evaluateSectionARow(row, {
      status: 200,
      body: { verdict: row.expect.verdict },
    });
    assert.equal(pass.tone, "pass");
    const bad = evaluateSectionARow(row, {
      status: 200,
      body: { verdict: "mismatch", reasons: ["amount"] },
    });
    assert.equal(bad.tone, "red");
  });
}

test("section A — 503 はリトライ後も同じなら警告", () => {
  const row = SECTION_A_ROWS[0]!;
  const w = evaluateSectionARow(row, { status: 503, body: { error: "chain_unreadable" } });
  assert.equal(w.tone, "warn");
});

test("2026-12-25 誤り — ゼロ hash の feedback_hash mismatch は赤（ API が誤り）", () => {
  const bytes = toBytes("{}");
  const uri = parseDataFeedbackUri("data:application/json;base64," + Buffer.from("{}", "utf8").toString("base64"));
  assert.ok(
    falseAlarmFeedbackHashMismatch({
      recordedHash: ZERO,
      uri,
    }),
  );
});

test("2026-12-25 誤り — 本文が一致するのに mismatch なら赤", () => {
  const json = '{"proofOfPayment":{"txHash":"0x1"}}';
  const raw = new TextEncoder().encode(json);
  const hash = hashFeedbackBytes(raw);
  const uri = parseDataFeedbackUri("data:application/json;base64," + Buffer.from(json, "utf8").toString("base64"));
  assert.ok(isZeroFeedbackHash(ZERO) === true);
  assert.ok(
    falseAlarmFeedbackHashMismatch({
      recordedHash: hash,
      uri,
    }),
  );
});

test("2026-12-25 誤り — gzip data: は圧縮前後どちらかが一致すれば赤（ API mismatch が誤り）", () => {
  const json = '{"proofOfPayment":{"txHash":"0xcc"}}';
  const raw = new TextEncoder().encode(json);
  const gz = new Uint8Array(gzipSync(raw));
  const hash = hashFeedbackBytes(raw);
  assert.ok(hashMatchesFeedbackHash(hash, raw, gz));
  const meta = "application/json;enc=gzip;base64";
  const opened = openDataUriBytes(gz, meta);
  const uri = {
    contentBytes: opened.bodyBytes,
    gzipPayloadBytes: opened.gzipPayloadBytes,
    json: JSON.parse(json),
    unreadable: false,
  };
  assert.ok(
    falseAlarmFeedbackHashMismatch({
      recordedHash: hash,
      uri,
    }),
  );
});

test("2026-12-25 誤り — 取引があるのに tx_not_found は赤", () => {
  assert.ok(falseAlarmTxNotFound("found_success"));
  assert.ok(falseAlarmTxNotFound("found_failed"));
  assert.equal(falseAlarmTxNotFound("not_found"), false);
});

test("2026-12-25 誤り — 成功取引なのに tx_failed は赤", () => {
  assert.ok(falseAlarmTxFailed("found_success"));
  assert.equal(falseAlarmTxFailed("found_failed"), false);
});

test("buildReport — 比べた件数 0 は赤", () => {
  const r = buildErc8004CanaryReport({ sectionA: [], sectionB: [], valueMismatchCount: 0 });
  assert.equal(r.ok, false);
  assert.equal(r.compared, 0);
  assert.match(formatSummaryLine(r), /^✖ erc8004-check-canary:/);
});

test("buildReport — 警告が比べた件数の半分超は赤", () => {
  const warns: SectionAResult[] = Array.from({ length: 3 }, (_, i) => ({
    section: "A",
    row: SECTION_A_ROWS[0]!,
    tone: "warn",
    detail: String(i),
    compared: true,
  }));
  const r = buildErc8004CanaryReport({ sectionA: warns, sectionB: [], valueMismatchCount: 0 });
  assert.equal(r.compared, 3);
  assert.equal(r.ok, false);
});

test("buildReport — amount/token mismatch が 4 件で赤", () => {
  const r = buildErc8004CanaryReport({
    sectionA: [{ section: "A", row: SECTION_A_ROWS[0]!, tone: "pass", detail: "ok", compared: true }],
    sectionB: [],
    valueMismatchCount: 4,
  });
  assert.equal(r.ok, false);
});

test("workflow — erc8004-check-canary job（ofac 型）", () => {
  const yml = readFileSync(join(process.cwd(), ".github/workflows/surface-canary.yml"), "utf8");
  assert.match(yml, /erc8004-check-canary:/);
  assert.match(yml, /timeout-minutes: 30/);
  assert.match(yml, /label erc8004-check-canary/);
  assert.match(yml, /ERC-8004 check disagrees with the chain \(erc8004-check-canary\)/);
  assert.match(yml, /actions\/checkout@11d5960a326750d5838078e36cf38b85af677262/);
  assert.match(yml, /NPM_CONFIG_IGNORE_SCRIPTS/);
  assert.match(yml, /erc8004-check-canary\.json/);
  assert.match(yml, /CLEAN_SUMMARY=\$\(printf/);
  assert.match(yml, /tr '@' '_'/);
});

test("script — 3 秒間隔・--out・erc8004-check import しない", () => {
  const script = readFileSync(join(process.cwd(), "scripts/erc8004-check-canary.ts"), "utf8");
  assert.match(script, /MIN_GAP_MS = 3_100/);
  assert.match(script, /formatSummaryLine/);
  for (const src of [script, readFileSync(join(process.cwd(), "src/lib/surface-canary/erc8004.ts"), "utf8")]) {
    assert.doesNotMatch(src, /lib\/(erc8004-check|payment-proof)|from "\.\.\/(erc8004-check|payment-proof)/);
  }
});

// ---- B の表を1行ずつ。自分で確かめられなかった物は pass にしない。 ----
const JSON_BODY = '{"a":1}';
const readable: UriBytes = { contentBytes: new TextEncoder().encode(JSON_BODY), gzipPayloadBytes: null, json: { a: 1 }, unreadable: false };
const html: UriBytes = { contentBytes: new TextEncoder().encode("<html>"), gzipPayloadBytes: null, json: null, unreadable: false };
const dead: UriBytes = { contentBytes: null, gzipPayloadBytes: null, json: null, unreadable: true };
const OTHER_HASH = `0x${"ab".repeat(32)}`;
const mm = (...reasons: string[]): ApiCheckBody => ({ verdict: "mismatch", reasons });
const toneOf = (body: ApiCheckBody, over: { hash?: string; uri?: UriBytes; tx?: TxRead; feedbackURI?: string } = {}) =>
  classifySectionB({
    body,
    onChain: { agentId: "1", client: "0x1", feedbackIndex: "1", feedbackURI: over.feedbackURI ?? "https://example.test/f.json", feedbackHash: over.hash ?? OTHER_HASH, blockNumber: 1n, logIndex: 0 },
    uri: over.uri ?? readable,
    txRead: over.tx ?? "unreadable",
  });

for (const [name, got, tone] of [
  ["hash がゼロの mismatch", toneOf(mm("feedback_hash"), { hash: ZERO }), "red"],
  ["hash が一致する mismatch", toneOf(mm("feedback_hash"), { hash: hashFeedbackBytes(readable.contentBytes!) }), "red"],
  ["hash が本当に違う mismatch", toneOf(mm("feedback_hash")), "pass"],
  ["中身を読めない hash の mismatch", toneOf(mm("feedback_hash"), { uri: dead }), "warn"],
  ["在る取引の tx_not_found", toneOf(mm("tx_not_found"), { tx: "found_success" }), "red"],
  ["失敗した取引の tx_not_found", toneOf(mm("tx_not_found"), { tx: "found_failed" }), "red"],
  ["本当に無い取引の tx_not_found", toneOf(mm("tx_not_found"), { tx: "not_found" }), "pass"],
  ["取引を読めない tx_not_found", toneOf(mm("tx_not_found"), { tx: "unreadable" }), "warn"],
  ["ほかの鎖の tx_not_found", toneOf(mm("tx_not_found"), { tx: "non_base" }), "warn"],
  ["成功した取引の tx_failed", toneOf(mm("tx_failed"), { tx: "found_success" }), "red"],
  ["失敗した取引の tx_failed", toneOf(mm("tx_failed"), { tx: "found_failed" }), "pass"],
  ["取引が無い tx_failed", toneOf(mm("tx_failed"), { tx: "not_found" }), "warn"],
  ["金額の mismatch", toneOf(mm("amount")), "warn"],
  ["宛先の mismatch", toneOf(mm("recipient")), "warn"],
  ["理由が2つで片方が誤り", toneOf(mm("amount", "feedback_hash"), { hash: ZERO }), "red"],
  ["知らない理由", toneOf(mm("something_new")), "warn"],
  ["HTML を返す先の hash の mismatch", toneOf(mm("feedback_hash"), { uri: html }), "warn"],
  ["知らない理由の no_proof", toneOf({ verdict: "no_proof" }), "warn"],
  ["支払いの無い記録の no_proof", toneOf({ verdict: "no_proof", no_proof_reason: "no_proof_in_feedback" }), "pass"],
  ["理由の無い mismatch", toneOf(mm()), "red"],
  ["URI が在るのに no_feedback_uri", toneOf({ verdict: "no_proof", no_proof_reason: "no_feedback_uri" }), "red"],
  ["URI が無い no_feedback_uri", toneOf({ verdict: "no_proof", no_proof_reason: "no_feedback_uri" }, { feedbackURI: "" }), "pass"],
  ["自分は読める unreadable", toneOf({ verdict: "unreadable", unreadable_reason: "feedback_uri_unreadable" }), "warn"],
  ["自分も読めない unreadable", toneOf({ verdict: "unreadable", unreadable_reason: "feedback_uri_unreadable" }, { uri: dead }), "skip"],
  ["HTML の unreadable", toneOf({ verdict: "unreadable", unreadable_reason: "feedback_uri_unreadable" }, { uri: html }), "skip"],
  ["鎖が読めない unreadable", toneOf({ verdict: "unreadable", unreadable_reason: "payment_tx_unreadable" }), "warn"],
  ["verdict の無い応答", toneOf({}), "red"],
] as const) {
  test(`B — ${name} は ${tone}`, () => {
    assert.equal(got.tone, tone);
    assert.equal(got.compared, tone !== "skip");
  });
}

test("B — 金額・通貨・宛先の不一致は数える", () => {
  for (const reason of ["amount", "token", "recipient"]) assert.equal(toneOf(mm(reason)).valueMismatch, true);
  assert.equal(toneOf(mm("feedback_hash")).valueMismatch, false);
});

test("Base の書き方の違いは同じ鎖", () => {
  for (const c of ["eip155:8453", "8453", "base", "Base", null]) assert.equal(isBaseChainName(c), true);
  for (const c of ["eip155:1", "xrpl", "base-sepolia", "eip155:84532"]) assert.equal(isBaseChainName(c), false);
});

test("記録を読めない日は、A が全部合格でも赤", () => {
  const sectionA: SectionAResult[] = SECTION_A_ROWS.map((row) => ({ section: "A", row, tone: "pass", detail: "ok", compared: true }));
  assert.equal(buildErc8004CanaryReport({ sectionA, sectionB: [], sectionBNote: "rpc_unreadable", valueMismatchCount: 0 }).ok, false);
  assert.equal(buildErc8004CanaryReport({ sectionA, sectionB: [], sectionBNote: "no_records", valueMismatchCount: 0 }).ok, true);
});

test("半分の判定は、読めなかった物だけを数える", () => {
  const sectionA: SectionAResult[] = SECTION_A_ROWS.map((row) => ({ section: "A", row, tone: "pass", detail: "ok", compared: true }));
  const b = (n: number, unread: boolean) => Array.from({ length: n }, (_, i) => ({ section: "B" as const, key: String(i), tone: "warn" as const, detail: "", compared: true, unread }));
  assert.equal(buildErc8004CanaryReport({ sectionA, sectionB: b(25, false), valueMismatchCount: 0 }).ok, true, "ほかの鎖の警告だけなら緑");
  assert.equal(buildErc8004CanaryReport({ sectionA, sectionB: b(25, true), valueMismatchCount: 0 }).ok, false, "読めない物が半分を超えたら赤");
  assert.equal(buildErc8004CanaryReport({ sectionA, sectionB: b(8, true), valueMismatchCount: 0 }).ok, true, "ちょうど半分は赤にしない");
});

test("percent で書いた gzip も、前と後の両方の hash を見る", () => {
  const raw = Buffer.from('{"a":"é"}', "utf8");
  const gz = gzipSync(raw);
  const pct = [...gz].map((b) => `%${b.toString(16).padStart(2, "0")}`).join("");
  const uri = parseDataFeedbackUri(`data:application/json;enc=gzip,${pct}`);
  assert.equal(uri.unreadable, false);
  for (const h of [hashFeedbackBytes(raw), hashFeedbackBytes(gz)]) assert.equal(toneOf(mm("feedback_hash"), { hash: h, uri }).tone, "red");
  const plain = parseDataFeedbackUri(`data:application/json,${encodeURIComponent('{"a":"é"}')}`);
  assert.equal(hashFeedbackBytes(plain.contentBytes!), hashFeedbackBytes(raw));
  assert.equal(parseDataFeedbackUri("data:application/json,%zz").unreadable, true);
});

// ---- 応答の種類 × 期待 の全部の組み合わせ。穴を1つずつ塞がず、表で固定する。 ----
const V = (verdict: string): ApiCheckBody => ({ verdict });
const ANSWERS: readonly [string, FetchOutcome, "A-verdict", string, "A-404", string, "B", string][] = [
  ["つながらない", { status: null, body: null }, "A-verdict", "warn", "A-404", "warn", "B", "warn"],
  ["429", { status: 429, body: { error: "rate_limited" } }, "A-verdict", "warn", "A-404", "warn", "B", "warn"],
  ["500 JSON", { status: 500, body: { error: "internal" } }, "A-verdict", "warn", "A-404", "warn", "B", "warn"],
  ["502 HTML", { status: 502, body: null }, "A-verdict", "warn", "A-404", "warn", "B", "warn"],
  ["503", { status: 503, body: { error: "chain_unreadable" } }, "A-verdict", "warn", "A-404", "warn", "B", "warn"],
  ["500 に期待の verdict", { status: 500, body: V("verified") }, "A-verdict", "warn", "A-404", "warn", "B", "warn"],
  ["200 HTML", { status: 200, body: null }, "A-verdict", "warn", "A-404", "red", "B", "warn"],
  ["200 期待の verdict", { status: 200, body: V("verified") }, "A-verdict", "pass", "A-404", "red", "B", "verdict"],
  ["200 違う verdict", { status: 200, body: V("mismatch") }, "A-verdict", "red", "A-404", "red", "B", "verdict"],
  ["200 違う verdict と error", { status: 200, body: { verdict: "mismatch", error: "chain_unreadable" } }, "A-verdict", "red", "A-404", "red", "B", "verdict"],
  ["200 unreadable", { status: 200, body: V("unreadable") }, "A-verdict", "warn", "A-404", "red", "B", "verdict"],
  ["200 verdict 無し", { status: 200, body: {} }, "A-verdict", "red", "A-404", "red", "B", "verdict"],
  ["404 feedback_not_found", { status: 404, body: { error: "feedback_not_found" } }, "A-verdict", "red", "A-404", "pass", "B", "red"],
  ["404 別の error", { status: 404, body: { error: "not_found" } }, "A-verdict", "red", "A-404", "red", "B", "red"],
  ["404 HTML", { status: 404, body: null }, "A-verdict", "red", "A-404", "red", "B", "red"],
  ["400", { status: 400, body: { error: "invalid_query" } }, "A-verdict", "red", "A-404", "red", "B", "red"],
];
const VERIFIED_ROW = SECTION_A_ROWS.find((r) => r.expect.kind === "verdict" && r.expect.verdict === "verified")!;
const MISSING_ROW = SECTION_A_ROWS.find((r) => r.expect.kind === "http404")!;
for (const [name, outcome, , onVerdict, , on404, , onB] of ANSWERS) {
  test(`応答の表 — ${name}: A verdict=${onVerdict} / A 404=${on404} / B=${onB}`, () => {
    assert.equal(evaluateSectionARow(VERIFIED_ROW, outcome).tone, onVerdict);
    assert.equal(evaluateSectionARow(MISSING_ROW, outcome).tone, on404);
    const b = evaluateSectionBStatus(outcome);
    assert.equal(b === null ? "verdict" : b.tone, onB);
    if (b) assert.equal(b.unread, b.tone === "warn");
    if (answerKind(outcome) === "no_answer") assert.deepEqual([onVerdict, on404, onB], ["warn", "warn", "warn"]);
  });
}

test("決まった8件が答えられない日は、直近の記録が全部合格でも赤", () => {
  const a = (warn: number): SectionAResult[] =>
    SECTION_A_ROWS.map((row, i) => evaluateSectionARow(row, i < warn ? { status: 500, body: { error: "internal" } } : row.expect.kind === "http404" ? { status: 404, body: { error: "feedback_not_found" } } : { status: 200, body: V(row.expect.verdict) }));
  const sectionB = Array.from({ length: 40 }, (_, i) => ({ section: "B" as const, key: String(i), tone: "pass" as const, detail: "", compared: true, unread: false }));
  for (const [warn, ok] of [[0, true], [1, true], [4, true], [5, false], [8, false]] as const) {
    assert.equal(buildErc8004CanaryReport({ sectionA: a(warn), sectionB, valueMismatchCount: 0 }).ok, ok, `${warn} 件`);
  }
});

test("unreadable は、理由が何でも、先に中身を見る", () => {
  const onChain = { agentId: "1", client: "0x1", feedbackIndex: "1", feedbackURI: "https://example.com/f", feedbackHash: "0x" + "00".repeat(32), blockNumber: 1n, logIndex: 0 };
  const bytes = new TextEncoder().encode("{}");
  for (const unreadable_reason of [undefined, "payment_tx_unreadable", "feedback_uri_unreadable"]) {
    const of = (uri: Parameters<typeof classifySectionB>[0]["uri"]) =>
      classifySectionB({ body: { verdict: "unreadable", unreadable_reason }, onChain, uri, txRead: "unreadable" });
    const none = of({ unreadable: true, contentBytes: null, gzipPayloadBytes: null, json: null });
    assert.deepEqual([none.tone, none.compared, none.unread], ["skip", false, false]);
    const html = of({ unreadable: false, contentBytes: bytes, gzipPayloadBytes: null, json: null });
    assert.deepEqual([html.tone, html.compared, html.unread], ["skip", false, false]);
    const json = of({ unreadable: false, contentBytes: bytes, gzipPayloadBytes: null, json: {} });
    assert.deepEqual([json.tone, json.compared, json.unread], ["warn", true, true]);
  }
});

test("赤い行が1件でもあれば、残りが全部合格でも日は赤", () => {
  const sectionA = SECTION_A_ROWS.map((row, i) => evaluateSectionARow(row, row.expect.kind === "http404" ? { status: 404, body: { error: "feedback_not_found" } } : { status: 200, body: V(i === 0 ? "mismatch" : row.expect.verdict) }));
  assert.equal(sectionA.filter((x) => x.tone === "red").length, 1);
  const sectionB = Array.from({ length: 40 }, (_, i) => ({ section: "B" as const, key: String(i), tone: "pass" as const, detail: "", compared: true, unread: false }));
  const report = buildErc8004CanaryReport({ sectionA, sectionB, valueMismatchCount: 0 });
  assert.equal(report.ok, false);
  assert.equal(report.failReasons.length, 1);
});
