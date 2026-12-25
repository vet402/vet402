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
  sanitizeIssueText,
  type SectionAResult,
} from "@/lib/surface-canary/erc8004";

const ZERO = `0x${"00".repeat(32)}`;

test("section A — 設計表の件数", () => {
  assert.equal(SECTION_A_ROWS.length, 8);
});

for (const row of SECTION_A_ROWS) {
  test(`section A — ${row.label}`, () => {
    if (row.expect.kind === "http404") {
      const pass = evaluateSectionARow(row, { kind: "ok", status: 404, body: { error: "feedback_not_found" } });
      assert.equal(pass.tone, "pass");
      const bad = evaluateSectionARow(row, { kind: "ok", status: 200, body: { verdict: "verified" } });
      assert.equal(bad.tone, "red");
      return;
    }
    const pass = evaluateSectionARow(row, {
      kind: "ok",
      status: 200,
      body: { verdict: row.expect.verdict },
    });
    assert.equal(pass.tone, "pass");
    const bad = evaluateSectionARow(row, {
      kind: "ok",
      status: 200,
      body: { verdict: "mismatch", reasons: ["amount"] },
    });
    assert.equal(bad.tone, "red");
  });
}

test("section A — 503 はリトライ後も同じなら警告", () => {
  const row = SECTION_A_ROWS[0]!;
  const w = evaluateSectionARow(row, { kind: "retry_exhausted", status: 503, body: { error: "chain_unreadable" } });
  assert.equal(w.tone, "warn");
});

test("2026-12-25 誤り — ゼロ hash の feedback_hash mismatch は赤（ API が誤り）", () => {
  const bytes = toBytes("{}");
  const uri = parseDataFeedbackUri("data:application/json;base64," + Buffer.from("{}", "utf8").toString("base64"));
  assert.ok(
    falseAlarmFeedbackHashMismatch({
      recordedHash: ZERO,
      feedbackUri: "data:application/json;base64,",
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
      feedbackUri: "data:application/json;base64,",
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
      feedbackUri: `data:${meta},`,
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
  const r = buildErc8004CanaryReport({ sectionA: [], sectionB: [], amountTokenMismatchCount: 0 });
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
  const r = buildErc8004CanaryReport({ sectionA: warns, sectionB: [], amountTokenMismatchCount: 0 });
  assert.equal(r.compared, 3);
  assert.equal(r.ok, false);
});

test("buildReport — amount/token mismatch が 4 件で赤", () => {
  const r = buildErc8004CanaryReport({
    sectionA: [{ section: "A", row: SECTION_A_ROWS[0]!, tone: "pass", detail: "ok", compared: true }],
    sectionB: [],
    amountTokenMismatchCount: 4,
  });
  assert.equal(r.ok, false);
});

test("sanitizeIssueText — 制御文字と @ を落とす", () => {
  const s = sanitizeIssueText("hello@\u0000world", 100);
  assert.equal(s.includes("@"), false);
  assert.equal(s.includes("\u0000"), false);
});

test("workflow — erc8004-check-canary job（ofac 型）", () => {
  const yml = readFileSync(join(process.cwd(), ".github/workflows/surface-canary.yml"), "utf8");
  assert.match(yml, /erc8004-check-canary:/);
  assert.match(yml, /timeout-minutes: 20/);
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
  assert.doesNotMatch(script, /@\/lib\/erc8004-check/);
  assert.doesNotMatch(script, /payment-proof/);
});

test("B 404 on chain — 常に赤", async () => {
  const { evaluateSectionB404 } = await import("@/lib/surface-canary/erc8004");
  assert.equal(evaluateSectionB404(true).tone, "red");
  assert.equal(evaluateSectionB404(false).tone, "pass");
});