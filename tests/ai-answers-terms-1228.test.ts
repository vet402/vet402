// 払う前の答えの読み方: 通貨の名と小数の額・l0 と l1 と l2・paid_units・money.moved（2026-12-28・台帳 81）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { beforePaySummary, type BeforePayInput } from "@/lib/answer-summary/before-pay";
import { CHECK_HOW_TO_READ, withReadableTerms } from "@/lib/answer-summary/check-terms";
import { notCheckedSummary } from "@/lib/answer-summary/not-checked";
import { answerSummarySchema } from "@/lib/answer-summary/summary";
import { CHECK_ASYNC_NOTE, withShortNotes } from "@/lib/api/check-answer-notes";
import { ASYNC_RESULT_NOTE_CODES, ASYNC_RESULT_SCREEN_NOTE, withAsyncResultNote } from "@/lib/decision/async-result-note";
import { verifiedTermsSchema } from "@/lib/mcp/schemas";

const USDC: Record<string, string> = {
  "eip155:8453": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
};
const terms = (network: string, asset: string, amount: string) => ({ purchase_id: null, pay_to: `0x${"22".repeat(20)}`, asset, amount, decimals: 6 as const, network, scheme: "exact" as const, protocol: "x402" as const, verified_at: "2026-12-27T00:00:00.000Z" });

test("verified_terms に通貨の名と小数の額を足し、もとの欄は変えない。元の答えも書き換えない", () => {
  for (const [network, asset] of Object.entries(USDC)) {
    for (const [units, decimal] of [["7000", "0.007"], ["1", "0.000001"], ["1000000", "1"], ["12345678", "12.345678"], ["0", "0"]]) {
      const vt = terms(network, asset, units!);
      const out = Object.freeze({ recommendation: "ALLOW", verified_terms: Object.freeze(vt), other: 1 });
      const read = withReadableTerms(out);
      assert.deepEqual(read, { how_to_read: CHECK_HOW_TO_READ, ...out, verified_terms: { ...vt, asset_symbol: "USDC", amount_decimal: decimal } });
      verifiedTermsSchema.parse(read.verified_terms);
      assert.equal(Number(read.verified_terms!.amount_decimal) * 1e6, Number(units));
    }
  }
});

test("名を引けない資産は推測しない。記録の無い答えには読み方を足さない", () => {
  const unknown = terms("eip155:8453", `0x${"99".repeat(20)}`, "7000");
  assert.deepEqual(withReadableTerms({ recommendation: "WARN", verified_terms: unknown }).verified_terms, unknown);
  assert.deepEqual(withReadableTerms({ recommendation: null, verified_terms: null }), { recommendation: null, verified_terms: null });
  assert.equal(withReadableTerms({ recommendation: "BLOCK", verified_terms: null }).how_to_read, CHECK_HOW_TO_READ);
});

test("読み方の文は、4 つの語を全部言う", () => {
  for (const re of [/l0: the 402, read without paying/, /l1: a purchase by vet402/, /l2: its response against the declared output/, /refunds\.paid_units: what vet402 paid on Base purchases that failed on the seller's side, 0 when none did/]) assert.match(CHECK_HOW_TO_READ, re);
  assert.doesNotMatch(CHECK_HOW_TO_READ, /—|;| - |, not |\b(?:we|our|us)\b/i);
});

test("払う前の答えの money は、自分の支払いの失敗ではないと最初に言う", () => {
  const input: BeforePayInput = { recommendation: "ALLOW", not_in_catalog: false, reason_codes: [], reasons: [], delivery: null, verified_terms: null, verified_pay_to_by_network: [], pay_to_flags: [] };
  for (const s of [beforePaySummary(input), beforePaySummary({ ...input, recommendation: null, not_in_catalog: true }), notCheckedSummary("bad_request"), notCheckedSummary("unavailable")]) {
    answerSummarySchema.parse(s);
    assert.equal(s.money.moved, "not_checked");
    assert.equal(Object.keys(s.money)[0], "about");
    assert.equal(s.money.about, "The payment you have not made yet, so not_checked is no failure.");
  }
});

test("202 の扱いの長い文は短い文に替わり、対象のどの理由でも残る。ほかの理由の文は変わらない", () => {
  const now = Date.parse("2026-12-28T00:00:00Z");
  for (const code of [...ASYNC_RESULT_NOTE_CODES, "l0_pass"]) {
    const reasons = [{ code, text: withAsyncResultNote(code, "Fixed text.", now), effect: "none" }];
    const [r] = withShortNotes({ reasons }).reasons;
    assert.deepEqual(r, { code, text: code === "l0_pass" ? "Fixed text." : `Fixed text. ${CHECK_ASYNC_NOTE}`, effect: "none" });
    assert.equal(reasons[0]!.text.includes(ASYNC_RESULT_SCREEN_NOTE), code !== "l0_pass");
  }
  assert.match(CHECK_ASYNC_NOTE, /202 Accepted counts as delivered once vet402 fetches the finished result/);
});
