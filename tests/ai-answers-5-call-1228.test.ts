// call_with の見本を「そのまま送れる」と読ませない。ほかの財布の数・合った語を行に出す（2026-12-28）。無料の答えだけ。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { refundSummary } from "@/lib/after-pay/check";
import { PRESIGN_CALL_HOW } from "@/lib/answer-summary/presign-call";
import { parsePresignBody } from "@/lib/api/presign-handler";
import { renderApiMarkdown } from "@/lib/front-door/api-page";
import { AFTER_PAY_EXAMPLE_BODY, renderEntryMarkdown } from "@/lib/front-door/entry";
import { othersOf, othersText } from "@/lib/answer-summary/others";
import { CHECK_CALL_WITH_NOTE, withPaidShape, withShortNotes } from "@/lib/api/check-answer-notes";
import { callWithFromDeclaration, namedUnmarked, PAST_DATE_BLANK, withoutChoiceTotals, type CallWith } from "@/lib/find/call-with";
import { shownCheck, shownOthers } from "@/lib/find/find-checks";
import { FIND_HOW_TO_USE } from "@/lib/find/find-help";
import { matchWordsOf } from "@/lib/find/terms";
import { callWithOut, checkSellerOutput } from "@/lib/mcp/schemas";
import { sendLine } from "@/lib/short-url/find-answer";

const URL_A = "https://api.example.com/next";
const NOW = new Date("2026-12-28T00:00:00.000Z");
type Props = Record<string, Record<string, unknown>>;
const input = (parts: Record<string, unknown>) => ({ properties: { input: { properties: parts } } });
const get = (required: string[] | undefined, properties: Props, queryParams: Record<string, unknown> = {}, url = URL_A) =>
  callWithFromDeclaration({ url, method: "GET" }, { declaredSchema: input({ queryParams: { ...(required ? { required } : {}), properties } }), declaredInput: { queryParams } })!;
const post = (required: string[], properties: Props) =>
  callWithFromDeclaration({ url: URL_A, method: "POST" }, { declaredSchema: input({ body: { type: "object", required, properties } }), declaredInput: null })!;

const CODES = Array.from({ length: 36 }, (_, i) => `C${String(i).padStart(2, "0")}`);
const HOLIDAY: Props = {
  country: { type: "string", enum: ["C01", ...CODES.filter((c) => c !== "C01")] },
  after: { type: "string", format: "date", description: "Find the first one after this date; defaults to today (UTC)" },
  language: { type: "string", description: "Optional language." },
  subdivision: { type: "string", description: "Optional region code." },
};
const holiday = get(["country", "after"], HOLIDAY, { after: "2026-02-01", country: "C01", language: "EN", subdivision: "C01-BE" });

test("省ける入力の見本は外し、過ぎた日付は値を出さず、ready は false のまま自分の値を入れてと言う", () => {
  const c = namedUnmarked(holiday, NOW);
  assert.deepEqual(c.query, { country: "C01", after: PAST_DATE_BLANK });
  assert.deepEqual(["ready" in c, c.ready_with_your_values], [false, true]);
  assert.deepEqual(c.declared!.optional, ["language", "subdivision"]);
  assert.match(c.about!, /^These are the seller's example values, so put in your own before you send\./);
  assert.match(c.about!, /The seller marks after as required, and its own description gives a default\./);
  assert.equal(c.reason, "past_example_date. The seller's example date for after has passed, so choose one.");
  // 元の答え（有料の答えも同じ物を読む）は書き換えない。
  assert.deepEqual(holiday.query, { after: "2026-02-01", country: "C01", language: "EN", subdivision: "C01-BE" });
  assert.equal(holiday.ready, true);
  assert.equal(callWithOut.safeParse(c).success, true);
});

test("売り手が値を1つに決めた入力は、過ぎた日付に見えてもその値のまま送れると言う", () => {
  const v = namedUnmarked(get(["version"], { version: { type: "string", enum: ["2024-06-20"] } }, { version: "2024-06-20" }), NOW);
  assert.deepEqual([v.query, v.ready, v.reason], [{ version: "2024-06-20" }, true, null]);
  assert.doesNotMatch(v.about!, /put in your own/);
});

test("性質: 無料の答えで ready が true なのは、替える値が 1 つも無い時だけ。過ぎた日付は、売り手が 1 つに決めた値のほかに残らない", () => {
  const dates = ["2026-02-01", "2025-12-31T10:00:00Z", "2026-12-28", "2027-01-01", "Osaka"];
  let ready = 0;
  let yours = 0;
  for (const required of [undefined, [], ["a"], ["a", "b"]]) {
    for (const a of dates) {
      for (const b of dates) {
        for (const only of [false, true]) {
          const props: Props = { a: only ? { type: "string", enum: [a] } : { type: "string" }, b: { type: "string" } };
          for (const raw of [get(required, props, { a, b }), get(required, props, { a }), get(required, { a: props.a! }, { a }), post(required ?? [], { a: { type: "string", example: a }, b: { type: "string", example: b } })]) {
            const c = namedUnmarked(raw, NOW);
            // 売り手が 1 つに決めた値だけは、日付に見えてもそのまま残る。
            const chosen = c.declared!.required.filter((r) => r.one_of?.length === 1).map((r) => r.name);
            const free = Object.entries({ ...(c.query ?? {}), ...((c.body as object | null) ?? {}) }).filter(([n]) => !chosen.includes(n));
            assert.doesNotMatch(JSON.stringify(free), /2026-02-01|2025-12-31/);
            assert.equal(callWithOut.safeParse(c).success, true, JSON.stringify(c));
            if (c.ready) {
              ready++;
              const names = [...Object.keys(c.query ?? {}), ...Object.keys((c.body as object | null) ?? {})];
              for (const n of names) assert.equal(c.declared!.required.find((r) => r.name === n)?.one_of?.length, 1, JSON.stringify(c));
              assert.equal(c.ready_with_your_values, undefined);
            }
            if (c.ready_with_your_values) yours++;
            if (raw.ready === false) assert.ok(!c.ready && !c.ready_with_your_values, "足りない要求を、そろったと言わない");
          }
        }
      }
    }
  }
  assert.ok(ready > 0 && yours > 0, `${ready} ${yours}`);
});

test("必須の印が無い宣言では、見本の値を外さない。値の入った URL も、そのまま送れるとは言わない", () => {
  const unmarked = namedUnmarked(get([], { a: {}, b: {} }, { a: "1", b: "2" }), NOW);
  assert.deepEqual(unmarked.query, { a: "1", b: "2" });
  assert.deepEqual(["ready" in unmarked, unmarked.ready_with_your_values], [false, true]);
  const inUrl = namedUnmarked(get(["city"], { city: { type: "string" } }, {}, `${URL_A}?city=Osaka`), NOW);
  assert.deepEqual([inUrl.ready, inUrl.ready_with_your_values], [undefined, true]);
  assert.match(inUrl.reason!, /^value_in_url\./);
  const none = namedUnmarked(callWithFromDeclaration({ url: URL_A, method: "GET" }, { declaredSchema: { properties: { input: { properties: { type: { const: "http" } }, additionalProperties: false } } }, declaredInput: null })!, NOW);
  assert.deepEqual([none.ready, none.ready_with_your_values], [true, undefined]);
});

test("one_of を切った時は、売り手が並べた数も言う。有料の答えには足さない", () => {
  const country = namedUnmarked(holiday, NOW).declared!.required[0]!;
  assert.equal(country.one_of!.length, 8);
  assert.equal(country.one_of_total, 36);
  assert.equal("one_of_total" in get(["m"], { m: { enum: ["a", "b"] } }).declared!.required[0]!, false);
  assert.ok(!JSON.stringify(withoutChoiceTotals(holiday)).includes("one_of_total"));
  const paid = withPaidShape({ recommendation: "ALLOW", others_30d: { payments: 1, wallets: 1 }, call_with: { ...holiday, note: "n" } });
  assert.ok(!/one_of_total|others_30d|ready_with_your_values/.test(JSON.stringify(paid)));
  assert.equal((paid.call_with as CallWith).ready, true);
});

test("支払いの見出しの名前を版ごとに言い、送った値と同じだとも送っていないとも言わない", () => {
  for (const text of [CHECK_CALL_WITH_NOTE, FIND_HOW_TO_USE]) assert.match(text, /PAYMENT-SIGNATURE \(x402Version 2\) or X-PAYMENT \(1\)/);
  assert.doesNotMatch(CHECK_CALL_WITH_NOTE, /did not send/);
  const note = (withShortNotes({ call_with: { ...holiday, note: "x" } }) as { call_with: { note: string } }).call_with.note;
  assert.equal(note, CHECK_CALL_WITH_NOTE);
});

test("ほかの財布の数: facts の値だけから作り、0 は買い手がいない証拠でないと言う", () => {
  assert.deepEqual(othersOf({ settlement_30d_real: 41, unique_payers_30d_real: 7, settlement_30d_raw: 99 }), { payments: 41, wallets: 7 });
  for (const bad of [null, {}, { settlement_30d_real: 1 }, { settlement_30d_real: "1", unique_payers_30d_real: 1 }]) assert.equal(othersOf(bad), null);
  assert.match(othersText({ payments: 1200, wallets: 1 }), /^1,200 payments to this listing from 1 wallet in 30 days, without vet402/);
  assert.match(othersText({ payments: 0, wallets: 0 }), /no proof of no buyers/);
  const c = { recommendation: "ALLOW" as const, reason_codes: [], checked_at: null, others: { payments: 2, wallets: 1 } };
  assert.equal("others" in shownCheck(c), false);
  assert.deepEqual(shownOthers(c), { others_30d: { payments: 2, wallets: 1 } });
  assert.deepEqual(shownOthers({ ...c, others: null }), {});
});

test("check の method の説明は、省いた時の実際の順（GET、次に POST）を言う", () => {
  const yaml = readFileSync("docs/openapi.yaml", "utf8");
  assert.ok(!yaml.includes("(default GET)"));
  assert.equal(yaml.split("Left out, vet402 looks for a GET listing first, then POST.").length - 1, 2);
});

test("match: 頼んだ語のうち、その行の道か説明にある語だけ。意味の無い語は出さない", () => {
  const row = { url: "https://x.example/scrape", description: "Turns a web page into text." };
  assert.deepEqual(matchWordsOf("scrape a web page for me in osaka", row), ["scrape", "web", "page"]);
  assert.deepEqual(matchWordsOf("weather", { url: "https://x.example/scrape", description: null }), []);
});

test("/find の文字: 見本の値の行は、自分の値でと言う", () => {
  assert.match(sendLine(namedUnmarked(holiday, NOW)), /^Send: query country, after, with your own values\. The JSON has an example for each$/);
});

test("払った後の例は、どの面でも payer を渡す。入口は 1,050 トークンの中で、見出しが無い時の手と、払い直してよい条件を言う", () => {
  const llms = readFileSync("public/llms.txt", "utf8");
  for (const text of [renderEntryMarkdown(), AFTER_PAY_EXAMPLE_BODY, renderApiMarkdown(), llms]) assert.match(text, /"transaction":"0xTRANSACTION_HASH","payer":"0x\w*WALLET","url":/);
  assert.match(renderEntryMarkdown(), /No header: base64 the 402 body\./);
  assert.match(PRESIGN_CALL_HOW, /With no such header, send the 402 body as base64\./);
});

test("presign: 見出しの無い 402 の本文を base64 にした物は、見出しの値と同じに読める", () => {
  const challenge = { x402Version: 1, accepts: [{ scheme: "exact", network: "base", maxAmountRequired: "7000", asset: "0x1", payTo: "0x2", description: "the seller's text" }] };
  const value = Buffer.from(JSON.stringify(challenge)).toString("base64");
  assert.ok(!value.includes("'"));
  const parsed = parsePresignBody(JSON.stringify({ url: URL_A, challenge: value }));
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.challenge, challenge);
});

test("返金の根拠の文: 桁を知っている資産は小数と通貨の名、知らない資産は読んだ数のまま", () => {
  const parts = (asset: string) => ({
    payment: { tx: "0xabc", network: "eip155:8453", status: "confirmed", block: 1, amount: "7000", asset, from: "0x1", to: "0x2", explorer: null, ambiguous: false },
    payee: { status: "not_checked", listing: null, listings_checked: 0, declared_pay_tos_total: 0 }, delivery: { status: "not_checked" }, grounds: [], input: {},
  }) as unknown as Parameters<typeof refundSummary>[0];
  const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
  assert.match(refundSummary(parts(USDC)), new RegExp(`moved 0\\.007 USDC \\(asset ${USDC}\\) from 0x1 to 0x2`));
  assert.match(refundSummary(parts("0xdead")), /moved 7000 atomic units of 0xdead from/);
});

test("MCP の check は、ほかの財布の支払いを find の行と同じ形の数で返せる。余分な欄は通さない", () => {
  const field = checkSellerOutput.shape.others_30d;
  assert.equal(field.safeParse({ payments: 2, wallets: 1 }).success, true);
  assert.equal(field.safeParse(undefined).success, true);
  assert.equal(field.safeParse({ payments: 2, wallets: 1, x: 1 }).success, false);
});
