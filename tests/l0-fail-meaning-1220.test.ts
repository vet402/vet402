// 2026-12-20: 公開の l0_fail 説明が fail_reason に関係なく
// "Two probes in a row got no valid 402 payment request." だった。
// 402 が返った price_mismatch 等では事実と食い違う。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { reasonCodeDocOf } from "@/lib/decision/reason-codes";
import { REASON_TEXT } from "@/lib/decision/reason-text";
import { L0_REASON_CODES } from "@/lib/observatory/l0-reasons";
import { codeExplanation } from "@/components/site/sellers/DecisionAnswer";

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const MEANING = "Two probes in a row failed vet402's 402 check.";
const FOR_PAYER = "Do not pay: two probes in a row failed vet402's 402 check.";
const OLD_MEANING = /got no valid 402 payment request|returned no valid HTTP 402 payment request/;
const OLD_FOR_PAYER = /not answering as an x402 seller/;
const NO_402_FACT = "The latest unpaid request got no valid 402 payment request.";

/**
 * fail_reason の全値。402 が返ったかは l0-probe.ts の分岐（status !== 402 より後か）で決めた。
 * 文は手で書いた期待値で、実装の表を写していない。
 */
const FAIL_REASON_ROWS: readonly {
  code: string;
  got402: boolean;
  fact: string;
}[] = [
  { code: "no_402", got402: false, fact: NO_402_FACT },
  { code: "dns", got402: false, fact: "The host name did not resolve, so the probe got no valid 402 payment request." },
  { code: "timeout", got402: false, fact: "The probe timed out before a response, so it got no valid 402 payment request." },
  { code: "network", got402: false, fact: "The connection failed before a response, so the probe got no valid 402 payment request." },
  { code: "redirect_limit", got402: false, fact: "The listed URL redirected more times than vet402 follows, so the probe got no valid 402 payment request." },
  { code: "tls", got402: false, fact: "The TLS handshake failed, so the probe got no valid 402 payment request." },
  { code: "unsafe_target", got402: false, fact: "vet402 sent no request to a non-public address, so the probe got no valid 402 payment request." },
  { code: "rate_limited", got402: false, fact: "The endpoint answered 429, so the probe got no valid 402 payment request." },
  { code: "path_template", got402: false, fact: "The listed URL still has an unfilled path parameter, so vet402 sent no request and got no valid 402 payment request." },
  { code: "request_shape", got402: false, fact: "The endpoint answered 400 or 422 before asking for payment, so the probe got no valid 402 payment request." },
  { code: "method_undeclared", got402: false, fact: "The listing had no declared HTTP method and was not probed, so the probe got no valid 402 payment request." },
  { code: "accepts_invalid", got402: true, fact: "The 402 had no payable accept with an amount, a payTo and an asset." },
  { code: "price_mismatch", got402: true, fact: "The 402 price differs from the listing." },
  { code: "metadata_mismatch", got402: true, fact: "The 402 payTo or network differs from the listing." },
  { code: "no_mpp_challenge", got402: true, fact: "The 402 carried no Payment challenge an MPP client can pay." },
  { code: "body_over_cap", got402: true, fact: "The 402 body was larger than vet402 reads, so the envelope was not read in full." },
  {
    code: "body_read_error",
    got402: true,
    fact: "The 402 body read stopped before the envelope was read in full.",
  },
  { code: "stale_declaration", got402: true, fact: "The 402 payTo or network differs from a stale catalog declaration or from the last vet402 purchase." },
];

const explain = (failReason: string | null) =>
  codeExplanation("l0_fail", { reasonCodes: ["l0_fail"], basis: null, l2MissingKeys: null, l0FailReason: failReason });

test("表は L0_REASON_CODES の fail_reason を漏れなく持つ", () => {
  assert.deepEqual(
    FAIL_REASON_ROWS.map((r) => r.code).sort(),
    L0_REASON_CODES.map((r) => r.code).sort(),
  );
});

test("l0_fail の meaning と forPayer は、402 が返った fail_reason でも正しい", () => {
  const doc = reasonCodeDocOf("l0_fail")!;
  assert.equal(doc.meaning, MEANING);
  assert.equal(doc.forPayer, FOR_PAYER);
  assert.doesNotMatch(doc.meaning, OLD_MEANING);
  assert.doesNotMatch(doc.forPayer, OLD_FOR_PAYER);
  assert.doesNotMatch(`${doc.meaning} ${doc.forPayer}`, /\b(we|our|us)\b|[;\u2013\u2014]/i);
});

test("fail_reason の全値で codeExplanation が表の事実の1文を足す", () => {
  for (const row of FAIL_REASON_ROWS) {
    const text = explain(row.code);
    assert.equal(text, `${MEANING} ${row.fact}`, row.code);
    if (row.got402) {
      assert.doesNotMatch(text!, /no valid 402 payment request/, row.code);
    } else {
      assert.match(text!, /no valid 402 payment request/, row.code);
    }
    assert.doesNotMatch(text!, /\b(we|our|us)\b|[;\u2013\u2014]/i, row.code);
  }
});

test("fail_reason が無い古い行は原因を決めつけない", () => {
  assert.equal(explain(null), `${MEANING} The probe records do not name the cause.`);
});

test("reason-codes の l0_fail 写しが揃っている", () => {
  assert.equal(REASON_TEXT.l0_fail, MEANING);
  const surfaces = [
    "src/lib/decision/reason-codes.ts",
    "src/lib/decision/reason-text.ts",
    "src/components/site/sellers/DecisionAnswer.tsx",
    "src/components/docs/ApiDocsRest.tsx",
    "docs/openapi.yaml",
    "data/listings/openapi.json",
    "src/lib/mcp/text.ts",
    "public/llms.txt",
    "public/llms-full-prose.txt",
  ];
  for (const file of surfaces) {
    const src = read(file);
    assert.doesNotMatch(src, /Two probes in a row got no valid 402 payment request/, file);
    assert.doesNotMatch(src, /Two probes in a row returned no valid HTTP 402 payment request/, file);
    assert.doesNotMatch(src, OLD_FOR_PAYER, file);
  }
  assert.match(read("src/components/docs/ApiDocsRest.tsx"), /REASON_CODES\.map\(/);
  assert.match(read("docs/openapi.yaml"), /src\/lib\/decision\/reason-codes\.ts/);
});
