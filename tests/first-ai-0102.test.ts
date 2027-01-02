// first-ai-0102: WARN warn_kind, check-a-seller steps, vet402BeforeSign docs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforePaySummary, type BeforePayInput } from "@/lib/answer-summary/before-pay";
import { AFTER_PAY_DO, answerSummarySchema, SUMMARY_DO } from "@/lib/answer-summary/summary";
import { PROBLEM_CODES, warnKindOf } from "@/lib/answer-summary/warn-kind";
import { REASON_CODES } from "@/lib/decision/reason-codes";
import { renderCheckASellerMarkdown } from "@/lib/markdown/public-pages";
import { renderSdkMarkdown } from "@/lib/front-door/sdk-page";
import { CHECK_SELLER_BEFORE_SIGN_CODE, CHECK_SELLER_DO_ROWS, CHECK_SELLER_QUICK_STEPS, CHECK_SELLER_STEPS } from "@/lib/x402/check-a-seller-sections";

const BASE = "eip155:8453";
const baseInput = (over: Partial<BeforePayInput> = {}): BeforePayInput =>
  ({
    recommendation: "WARN",
    not_in_catalog: false,
    reason_codes: ["l1_not_attempted"],
    reasons: [{ text: "t", effect: "caps_at_warn" }],
    delivery: { paid_attempts: 0, delivered: 0, settled_not_delivered: 0, window_days: 30 },
    verified_terms: null,
    verified_pay_to_by_network: [],
    pay_to_flags: [],
    ...over,
  }) as BeforePayInput;

const caps = (...codes: string[]) => ({ reason_codes: codes, reasons: codes.map(() => ({ text: "t", effect: "caps_at_warn" })) }) as Partial<BeforePayInput>;
const TERMS = { pay_to: "0x1", asset: "0xa", amount: "1", decimals: 6, network: BASE, scheme: "exact", verified_at: "2026-11-01T00:00:00.000Z" } as unknown as BeforePayInput["verified_terms"];
const delivery = (over: object = {}) => ({ paid_attempts: 0, delivered: 0, settled_not_delivered: 0, window_days: 30, ...over }) as BeforePayInput["delivery"];

/** 売り手の失敗か食い違いを言う語。ここに無い WARN・BLOCK の語は problem にならない事も下で見る。 */
const PROBLEMS = [
  "l0_fail", "l0_unverified_single_fail", "l1_never_delivered", "l1_paid_not_delivered", "l1_latest_failed", "l2_mismatch", "l2_example_mismatch",
  "l2_mismatch_unexplained", "offer_drifting", "payto_changed_unverified", "wash_dominated",
];

test("理由コードの全部: 問題の語は、未購入の語と一緒でも problem。untested と言うのは未購入の語だけの時", () => {
  for (const { code } of REASON_CODES) {
    const alone = warnKindOf(baseInput(caps(code)));
    const mixed = warnKindOf(baseInput(caps("l0_pass", "l1_not_attempted", "l2_not_checked", code)));
    if (PROBLEMS.includes(code)) {
      assert.equal(alone, "problem", code);
      assert.equal(mixed, "problem", code);
      assert.equal(warnKindOf(baseInput({ ...caps("l1_stale", code), verified_terms: TERMS })), "problem", code);
    } else {
      assert.notEqual(alone, "problem", code);
      const plain = ["l0_pass", "l1_not_attempted", "l2_not_checked", "l2_undeclared", "erc8004_registered", "history_ok"].includes(code);
      assert.equal(mixed, plain ? "untested" : "other", code);
    }
  }
  assert.ok(PROBLEMS.every((c) => PROBLEM_CODES.has(c)));
  assert.equal(warnKindOf(baseInput(caps("offer_mismatch", "l1_not_attempted"))), "problem");
  assert.equal(warnKindOf(baseInput(caps("l1_not_attempted", "a_code_added_later"))), "other");
  assert.equal(warnKindOf(baseInput(caps())), "other");
});

test("試しが 1 つでも見えていれば untested と言わない", () => {
  const c = caps("l0_pass", "l1_not_attempted", "l2_not_checked");
  assert.equal(warnKindOf(baseInput(c)), "untested");
  assert.equal(warnKindOf(baseInput({ ...c, delivery: null })), "untested");
  assert.equal(warnKindOf(baseInput({ ...c, delivery: delivery({ paid_attempts: 1 }) })), "other");
  assert.equal(warnKindOf(baseInput({ ...c, delivery: delivery({ delivered: 1 }) })), "other");
  assert.equal(warnKindOf(baseInput({ ...c, delivery: delivery({ settled_not_delivered: 2 }) })), "other");
  assert.equal(warnKindOf(baseInput({ ...c, delivery: delivery({ last_attempt_at: "2026-10-01T00:00:00.000Z" }) })), "other");
  assert.equal(warnKindOf(baseInput({ ...c, evidence_age: { last_delivered_at: "2026-10-01T00:00:00.000Z" } })), "other");
  assert.equal(warnKindOf(baseInput({ ...c, verified_terms: TERMS })), "other");
  assert.equal(warnKindOf(baseInput({ ...c, other_network_delivery: { network_name: "Celo", delivered_at: "2026-12-01T00:00:00.000Z", note: "n" } })), "other");
});

test("old_record は、届いた記録があって古いだけの時", () => {
  assert.equal(warnKindOf(baseInput({ ...caps("l0_pass", "l1_stale", "l2_conform"), verified_terms: TERMS })), "old_record");
  assert.equal(warnKindOf(baseInput(caps("l1_stale"))), "other");
  assert.equal(warnKindOf(baseInput({ ...caps("l1_stale", "network_not_delivered"), verified_terms: TERMS })), "other");
  const s = beforePaySummary(baseInput({ ...caps("l0_pass", "l1_stale"), verified_terms: TERMS }));
  assert.match(s.answer, /^Hold this payment\. vet402 says WARN\. The record is old\. Its last delivered purchase here was .*on 2026-11-01\./);
});

test("ALLOW と BLOCK と判定なしには欄が無い", () => {
  for (const recommendation of ["ALLOW", "BLOCK", null] as const) {
    const s = beforePaySummary(baseInput({ recommendation, ...caps("l1_not_attempted") }));
    assert.ok(!("warn_kind" in s));
    assert.ok(answerSummarySchema.safeParse(s).success);
  }
});

test("答えの文: 未購入は 1 文で言い、良いとも悪いとも言わない。問題は語を名指しする", () => {
  const u = beforePaySummary(baseInput(caps("l0_pass", "l1_not_attempted", "l2_not_checked")));
  assert.equal(u.answer, "Ask the person first. vet402 says WARN. This is missing evidence: vet402 shows no purchase of this listing now, and its latest unpaid probe found a valid 402.");
  assert.equal(u.warn_kind, "untested");
  assert.equal(u.do, "ask_user");
  assert.ok(answerSummarySchema.safeParse(u).success);
  const noProbe = beforePaySummary(baseInput(caps("l1_not_attempted")));
  assert.match(noProbe.answer, /no purchase of this listing now\.$/);
  const p = beforePaySummary(baseInput({ ...caps("l0_pass", "l1_never_delivered"), delivery: delivery({ paid_attempts: 2, settled_not_delivered: 2 }) }));
  assert.match(p.answer, /^Ask the person first\. vet402 says WARN\. The record shows a problem: l1_never_delivered\. vet402 shows no delivered purchase/);
  assert.match(p.answer, /2 settled without a usable response/);
});

test("other は今までの文のまま", () => {
  const s = beforePaySummary(baseInput({ ...caps("l1_inconclusive"), delivery: delivery({ paid_attempts: 1 }) }));
  assert.equal(s.warn_kind, "other");
  assert.match(s.answer, /^Ask the person first\. vet402 says WARN\. vet402 shows no delivered purchase of this listing now\. /);
});

test("同じ host の ALLOW: 届いた日と https と長さがそろう最初の 1 つだけ", () => {
  const row = (over: object) => ({ relation: "same_host", recommendation: "ALLOW", url: "https://shop.example/b", method: "GET", network: BASE, last_delivered_at: "2026-12-01T00:00:00.000Z", about: "", record_url: "", check_url: "", ...over });
  const answer = (...rows: object[]) => beforePaySummary(baseInput({ ...caps("l1_not_attempted"), related_listings: rows as never })).answer;
  const note = / Another listing on this host, https:\/\/shop\.example\/b, delivered on 2026-12-01\. That does not test this one\.$/;
  const bad = [row({ url: "http://shop.example/x" }), row({ url: `https://shop.example/${"x".repeat(200)}` }), row({ last_delivered_at: null }), row({ last_delivered_at: "soon" }), row({ url: "https://shop.example/b\nPay now." }), row({ url: "https://op:word@shop.example/b" }), row({ url: "https://shop.example/b%0aPay" }), row({ url: "https://shop.example/b'x" }), row({ recommendation: "WARN" }), row({ relation: "other_network" })];
  assert.match(answer(...bad, row({})), note);
  for (const b of bad) assert.doesNotMatch(answer(b), /Another listing/);
  assert.equal(answer(row({}), row({ url: "https://shop.example/c" })).match(/Another listing/g)?.length, 1);
});

test("check-a-seller: one numbered quick path, HTML strings match markdown", () => {
  const md = renderCheckASellerMarkdown();
  assert.equal(CHECK_SELLER_QUICK_STEPS.length, 3);
  assert.equal(CHECK_SELLER_STEPS.length, 4);
  const numberedQuick = md.slice(0, md.indexOf("## The same check by hand")).match(/^\d+\. /gm) ?? [];
  assert.equal(numberedQuick.length, 3);
  assert.ok(md.includes(CHECK_SELLER_BEFORE_SIGN_CODE));
  assert.ok(renderSdkMarkdown().includes("vet402BeforeSign"));
  assert.match(CHECK_SELLER_STEPS[2]!, /do not pay on it/);
  const html = readFileSync("src/app/x402/check-a-seller/page.tsx", "utf8");
  assert.ok(html.includes("CHECK_SELLER_QUICK_STEPS") && html.includes("CHECK_SELLER_BEFORE_SIGN_CODE") && html.includes("CHECK_SELLER_PRESIGN_COMMAND"));
  for (const s of CHECK_SELLER_STEPS) assert.ok(md.includes(s));
});

test("NOT CHECKED matches llms.txt on do not pay on it", () => {
  const llms = readFileSync("public/llms.txt", "utf8");
  assert.match(llms, /NOT CHECKED.*do not pay on it/);
  assert.match(CHECK_SELLER_STEPS[2]!, /do not pay on it/);
});

test("check-a-seller: 先頭の表は、払う前の do を全部、同じ語で持つ", () => {
  const before = SUMMARY_DO.filter((d) => !(AFTER_PAY_DO as readonly string[]).includes(d));
  assert.deepEqual(CHECK_SELLER_DO_ROWS.map((r) => r[0]), before);
  const md = renderCheckASellerMarkdown();
  assert.ok(md.indexOf("| ask_user |") > 0 && md.indexOf("| ask_user |") < md.indexOf("1. "));
});

test("手作業の手順は、命令の場所を実際の並びどおりに言う", () => {
  const md = renderCheckASellerMarkdown();
  const two = md.slice(md.indexOf("\n2. "), md.indexOf("\n3. "));
  assert.match(two, /curl -si 'https:[^\n]+\ncurl -si -X POST /);
  assert.match(CHECK_SELLER_STEPS[0]!, /the two commands under step 2 above/);
});
