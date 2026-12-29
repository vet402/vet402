// 払う前の要約で、answer・do・next が同じ事を言う（2026-12-30）。「払うな・人に聞け」と言いながら do が compare_first、のような組を、
// 判定 × 理由の符号 × 比べる条件の有無 × 渡された条件 × 口 の全部で探す。
import test from "node:test";
import assert from "node:assert/strict";
import { beforePaySummary, type BeforePayInput, type BeforePayOptions } from "@/lib/answer-summary/before-pay";
import { REASON_CODES } from "@/lib/decision/reason-codes";

const PAYEE = "0x1111111111111111111111111111111111111111";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const AT = "2026-12-20T00:00:00.000Z";
const URL_A = "https://api.example.com/v1/weather";
const terms = (network: string) => ({ pay_to: PAYEE, asset: USDC, amount: "10000", decimals: 6, network, scheme: "exact", verified_at: AT });
const SENT = { network: "eip155:8453", pay_to: PAYEE, asset: USDC, amount: "10000" };
const SENTS: Record<string, BeforePayOptions["sent"]> = {
  none: {}, network: { network: "eip155:8453" }, same: SENT, lower: { ...SENT, amount: "9000" }, higher: { ...SENT, amount: "10001" }, zero: { ...SENT, amount: "0" },
  payee: { ...SENT, pay_to: "0x2222222222222222222222222222222222222222" }, asset: { ...SENT, asset: "0x3333333333333333333333333333333333333333" },
  otherNet: { ...SENT, network: "eip155:42220" }, xrpl: { network: "xrpl:0", pay_to: "rXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX", asset: "RLUSD", amount: "0.01" }, noAmount: { ...SENT, amount: undefined },
};
const PLACES = { base: terms("eip155:8453"), hedera: terms("hedera:mainnet"), xrpl: terms("xrpl:0"), missing: null };

/** do ごとに、言ってよい出だしと、next に在ってはいけない言葉。 */
const SAYS: Record<string, { lead: RegExp; never: RegExp }> = {
  pay: { lead: /^(?:The network, pay_to and asset you sent match this record|vet402 has a delivered purchase to this pay_to)/, never: /ask the person|ask your user|do not pay/i },
  compare_first: { lead: /^Compare the (?:402 first|price with your own limit first)\. /, never: /ask the person|ask your user|hold the payment/i },
  ask_user: { lead: /^(?:Ask the person first|Ask your user before|Hold this payment)/, never: /^Pay this/ },
  do_not_pay: { lead: /^Do not pay/, never: /^(?:Pay|Compare|Ask)/ },
};

export function disagreements(s: { answer: string; do: string; next: string }): string[] {
  const rule = SAYS[s.do];
  if (!rule) return [`${s.do} は払う前の do ではない`];
  return [...(rule.lead.test(s.answer) ? [] : [`${s.do}: ${s.answer.slice(0, 90)}`]), ...(rule.never.test(s.next) ? [`${s.do} next: ${s.next.slice(0, 90)}`] : [])];
}

test("every verdict, reason, terms and offer: answer, do and next say one thing, and WARN is never compare_first or pay", () => {
  const found = new Set<string>();
  const seen = new Map<string, number>();
  for (const recommendation of ["ALLOW", "WARN", "BLOCK", null] as const)
    for (const code of [...REASON_CODES, null])
      for (const [place, vt] of Object.entries(PLACES))
        for (const [offer, sent] of Object.entries(SENTS))
          for (const extra of [{}, { not_in_catalog: true }, { network_unmatched: true }, { pay_to_flags: [{}] }])
            for (const opts of [{ mouth: "rest" }, { mouth: "mcp" }, { unusedLimit: true }] as BeforePayOptions[]) {
              const input = {
                recommendation, reason_codes: code ? [code] : [], not_in_catalog: false, verified_terms: vt, pay_to_flags: [],
                verified_pay_to_by_network: vt ? [{ network: vt.network, pay_to: PAYEE }] : [],
                delivery: { paid_attempts: 3, delivered: 2, settled_not_delivered: 1, window_days: 30, last_attempt_at: AT }, evidence_age: { last_delivered_at: AT }, ...extra,
              } as unknown as BeforePayInput;
              const s = beforePaySummary(input, { ...opts, sent, asked: { url: URL_A, method: "GET", listed: URL_A } });
              for (const d of disagreements(s)) found.add(`${recommendation}/${place}/${offer}: ${d}`);
              if (recommendation !== "ALLOW") assert.ok(s.do === "ask_user" || s.do === "do_not_pay", `${recommendation} ${code} ${place} ${offer} → ${s.do}`);
              seen.set(s.do, (seen.get(s.do) ?? 0) + 1);
            }
  assert.deepEqual([...found].slice(0, 12), []);
  assert.deepEqual([...seen.keys()].sort(), ["ask_user", "compare_first", "do_not_pay", "pay"]);
});

test("the table notices a text and a do that disagree", () => {
  assert.equal(disagreements({ answer: "Hold this payment. vet402 says WARN.", do: "compare_first", next: "Hold the payment and ask the person." }).length, 2);
  assert.equal(disagreements({ answer: "Do not pay. vet402 says BLOCK.", do: "ask_user", next: "x" }).length, 1);
  assert.equal(disagreements({ answer: "Ask the person first. x", do: "ask_user", next: "Hold the payment." }).length, 0);
});
