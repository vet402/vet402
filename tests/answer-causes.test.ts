// D2 S4（2026-12-10）: l0_fail の文は記録された落ち方から（src/lib/answer/causes.ts）。D16。
import { test } from "node:test";
import assert from "node:assert/strict";
import { L0_FAIL_CODES, L0_FAIL_TEXT, l0FailCauseOf, l0FailTextOf } from "@/lib/answer/causes";
import { L0_REASON_CODES } from "@/lib/observatory/l0-reasons";
import { explainReasons } from "@/lib/decision/reason-explain";
import { REASON_TEXT } from "@/lib/decision/reason-text";

/** tests/decision-reason-explain-1115.test.ts の公開の文の決まりと同じ物差し。 */
const FORBIDDEN = /\b(we|our|us|never|always|only|every|daily|guarantee|certified|verified by|trust)\b/i;
const ASSERTION_LAYOUT = /[;–—]| - /;

test("L0_REASON_CODES の verdict=fail の全てのコードに文がある（集合が一致）", () => {
  const fails = L0_REASON_CODES.filter((r) => r.verdict === "fail").map((r) => r.code).sort();
  assert.deepEqual([...L0_FAIL_CODES].sort(), fails);
  for (const code of fails) assert.ok(L0_FAIL_TEXT[code as keyof typeof L0_FAIL_TEXT], code);
});

test("price_mismatch: 文は価格の文、cause.code=price_mismatch・recorded", () => {
  const cause = l0FailCauseOf({ status: "fail", fail_reason: "price_mismatch" });
  assert.deepEqual(cause, { layer: "l0", code: "price_mismatch", recorded: true });
  const text = l0FailTextOf(cause!);
  assert.equal(text, L0_FAIL_TEXT.price_mismatch);
  assert.match(text, /declared price/);
  assert.doesNotMatch(text, /no valid HTTP 402/);
});

test("fail_reason が NULL の古い行: 原因を決めつけず 'do not name the cause'・recorded=false", () => {
  const cause = l0FailCauseOf({ status: "fail", fail_reason: null });
  assert.deepEqual(cause, { layer: "l0", code: "unrecorded", recorded: false });
  assert.match(l0FailTextOf(cause!), /do not name the cause/);
});

test("表に無い記録済みの語はその語を名指しし、安全でない語は unrecorded にする", () => {
  assert.match(l0FailTextOf(l0FailCauseOf({ status: "fail", fail_reason: "legacy_reason" })!), /legacy_reason/);
  assert.equal(l0FailCauseOf({ status: "fail", fail_reason: "<script>" })!.code, "unrecorded");
  assert.equal(l0FailCauseOf({ status: "pass", fail_reason: null }), null);
});

test("新しい文は公開の英文の約束を守る（1 文・we 不使用・セミコロンとダッシュ無し）", () => {
  const texts = [...Object.values(L0_FAIL_TEXT), l0FailTextOf({ layer: "l0", code: "legacy_reason", recorded: true })];
  for (const text of texts) {
    assert.doesNotMatch(text, FORBIDDEN, text);
    assert.doesNotMatch(text, ASSERTION_LAYOUT, text);
    assert.doesNotMatch(text, /\. /, text);
    assert.equal((text.match(/\./g) ?? []).length, 1, text);
    assert.ok(text.endsWith("."), text);
  }
});

test("explainReasons: l0 を渡すと l0_fail の文が落ち方の文、渡さなければ固定文（コードの説明）のまま", () => {
  const base = { codes: ["l0_fail"], role: "payer" as const, basis: null, observatoryId: "o", verifiedTerms: null, l2: null, l2PurchaseId: null };
  const withCause = explainReasons({ ...base, l0: { status: "fail", fail_reason: "no_mpp_challenge" } })[0];
  assert.equal(withCause.text, L0_FAIL_TEXT.no_mpp_challenge);
  assert.equal(withCause.effect, "sets_block");
  assert.equal(explainReasons(base)[0].text, REASON_TEXT.l0_fail);
});
