// 払う前の答えの先頭が、判定の下にある試しの数を言う（2026-12-28・台帳 69）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { beforePaySummary, NOT_TESTED, type BeforePayInput } from "@/lib/answer-summary/before-pay";
import { FIND_RULE } from "@/lib/find/find-handler";
import { wilsonLower, WILSON_MEANING } from "@/lib/find/rank";
import { TOOL_TEXT } from "@/lib/mcp/text";

const TERMS = { pay_to: `0x${"22".repeat(20)}`, asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", amount: "7000", decimals: 6, network: "eip155:8453", scheme: "exact", verified_at: "2026-11-28T18:01:54.553Z" };
const input = (n: number, delivered: number, over: Partial<BeforePayInput> = {}): BeforePayInput => ({
  recommendation: "ALLOW", not_in_catalog: false, reason_codes: [], reasons: [], pay_to_flags: [], verified_pay_to_by_network: [],
  verified_terms: TERMS, delivery: { paid_attempts: n, delivered, settled_not_delivered: n - delivered, window_days: 30 }, ...over,
});
// ALLOW の文の最後は、中身の正しさは試していないという 1 文。数の文はその前で終わる。
const said = (i: BeforePayInput) => {
  const { answer } = beforePaySummary(i, { mouth: "rest" });
  if (i.recommendation !== "ALLOW") return answer;
  assert.ok(answer.endsWith(` ${NOT_TESTED}`), answer);
  return answer.slice(0, -NOT_TESTED.length - 1);
};

test("先頭の文は、何回払って何回届いたか・期間・最後に届いた日を言う", () => {
  assert.equal(said(input(1, 1)), "Compare the 402 first. Past purchases: ALLOW. Its last delivered purchase here was 0.007 USDC on Base on 2026-11-28. Its one paid attempt here in the last 30 days delivered.");
  assert.match(said(input(45, 44)), /vet402 made 45 paid attempts here in the last 30 days, and 44 delivered\. 1 settled without a usable response\.$/);
});

test("どの判定でも、文の数は delivery の数と同じ。届いていない時に届いたと読める文を出さない", () => {
  for (const recommendation of ["ALLOW", "WARN", "BLOCK"] as const) {
    for (const reason_codes of [[], ["l1_latest_failed"]]) {
      for (let n = 0; n <= 12; n++) {
        for (let d = 0; d <= n; d++) for (let u = 0; u <= n - d; u++) {
          const text = said(input(n, d, { recommendation, reason_codes, delivery: { paid_attempts: n, delivered: d, settled_not_delivered: u, window_days: 30 } }));
          const label = `${recommendation} ${n}/${d}/${u}`;
          const rest = n - d - u;
          if (n === 0) assert.match(text, /This record shows no paid attempt here in the last 30 days\.$/, label);
          else if (n === 1) assert.match(text, d === 1 ? / Its one paid attempt here in the last 30 days delivered\.$/ : u === 1 ? / Its one paid attempt here in the last 30 days settled without a usable response\.$/ : / Its one paid attempt here in the last 30 days had no confirmed payment, or a result vet402 could not judge or caused itself\.$/, label);
          // 届いていない分は、使える答えが無かった数と、それ以外に分ける。足すと必ず全部の数になる。
          else assert.ok(text.endsWith(`vet402 made ${n} paid attempts here in the last 30 days, and ${d} delivered.${u ? ` ${u} settled without a usable response.` : ""}${rest ? ` ${rest} had no confirmed payment, or a result vet402 could not judge or caused itself.` : ""}`), label);
          assert.ok(text.length <= 400, label);
        }
      }
    }
  }
});

test("数の無い答え（記録なし・delivery が null）では、試しの数を言わない", () => {
  assert.doesNotMatch(said(input(1, 1, { delivery: null })), /paid attempt/);
  assert.doesNotMatch(said(input(0, 0, { recommendation: null, not_in_catalog: true, delivery: null, verified_terms: null })), /paid attempt/);
});

test("下限の意味は、関数で出した数と同じ。REST の規則の全文と MCP の説明の両方にある", () => {
  const [one, ten] = [wilsonLower(1, 1), wilsonLower(10, 10)].map((v) => v.toFixed(2));
  assert.equal(WILSON_MEANING, `The bound is low when tests are few: 1 of 1 delivered gives ${one}, and 10 of 10 gives ${ten}.`);
  assert.ok(FIND_RULE.includes(`then the latest paid test. ${WILSON_MEANING} A path match`));
  assert.match(TOOL_TEXT.find_x402_sellers.description, /Wilson lower bound of that rate, which is low when tests are few/);
});
