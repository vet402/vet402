// call_with の見本を「そのまま送れる」と読ませない。ほかの財布の数・合った語を行に出す（2026-12-28）。無料の答えだけ。
import { test } from "node:test";
import assert from "node:assert/strict";
import { othersOf, othersText } from "@/lib/answer-summary/others";
import { CHECK_CALL_WITH_NOTE, withPaidShape, withShortNotes } from "@/lib/api/check-answer-notes";
import { callWithFromDeclaration, namedUnmarked, PAST_DATE_BLANK, withoutChoiceTotals, type CallWith } from "@/lib/find/call-with";
import { shownCheck, shownOthers } from "@/lib/find/find-checks";
import { FIND_HOW_TO_USE } from "@/lib/find/find-help";
import { matchWordsOf } from "@/lib/find/terms";
import { callWithOut } from "@/lib/mcp/schemas";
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
  assert.equal(c.ready, false);
  assert.equal(c.ready_with_your_values, true);
  assert.deepEqual(c.declared!.optional, ["language", "subdivision"]);
  assert.match(c.about!, /^These are the seller's example values, so put in your own before you send\./);
  assert.match(c.about!, /The seller marks after as required, and its own description gives a default\./);
  assert.equal(c.reason, "past_example_date. The seller's example date for after has passed, so choose one.");
  // 元の答え（有料の答えも同じ物を読む）は書き換えない。
  assert.deepEqual(holiday.query, { after: "2026-02-01", country: "C01", language: "EN", subdivision: "C01-BE" });
  assert.equal(holiday.ready, true);
  assert.equal(callWithOut.safeParse(c).success, true);
});

test("性質: 無料の答えで ready が true なのは、替える値が 1 つも無い時だけ。過ぎた日付はどこにも残らない", () => {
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
            const values = JSON.stringify([c.query, c.body]);
            assert.doesNotMatch(values, /2026-02-01|2025-12-31/);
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
  assert.equal(unmarked.ready, false);
  const inUrl = namedUnmarked(get(["city"], { city: { type: "string" } }, {}, `${URL_A}?city=Osaka`), NOW);
  assert.deepEqual([inUrl.ready, inUrl.ready_with_your_values], [false, true]);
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

test("match: 頼んだ語のうち、その行の道か説明にある語だけ。意味の無い語は出さない", () => {
  const row = { url: "https://x.example/scrape", description: "Turns a web page into text." };
  assert.deepEqual(matchWordsOf("scrape a web page for me in osaka", row), ["scrape", "web", "page"]);
  assert.deepEqual(matchWordsOf("weather", { url: "https://x.example/scrape", description: null }), []);
});

test("/find の文字: 見本の値の行は、自分の値でと言う", () => {
  assert.match(sendLine(namedUnmarked(holiday, NOW)), /^Send: query country, after, with your own values\. The JSON has an example for each$/);
});
