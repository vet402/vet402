// 答えの 4 巡目（2026-12-28）: 取引が vet402 自身の購入の時・送り主・402 の形の検査・検索の次の手・短い答え。
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildAfterPay, type AfterPayDeps, type OwnPurchase, type PaymentRead } from "@/lib/after-pay/check";
import { beforePaySummary, type BeforePayInput } from "@/lib/answer-summary/before-pay";
import { SUMMARY_DO } from "@/lib/answer-summary/summary";
import { freeRangeSentence } from "@/lib/api/keyless-limits";
import { withShortNotes } from "@/lib/api/check-answer-notes";
import { challengeAcceptsForPay, judgeChallenge } from "@/lib/diagnose/judge";
import { callWithFromDeclaration, namedUnmarked } from "@/lib/find/call-with";
import { jobOf, searchedAs } from "@/lib/find/terms";
import { renderEntryMarkdown } from "@/lib/front-door/entry";
import { renderSdkMarkdown } from "@/lib/front-door/sdk-page";
import { answerText } from "@/lib/mcp/answer-text";
import { checkAfterPaymentOutput } from "@/lib/mcp/schemas";
import { shortTxText } from "@/lib/short-url/tx-answer";
import { matchLine } from "@/lib/url-prefix/answer";

delete process.env.DATABASE_URL;
const BASE = "eip155:8453";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const [SELLER, PAYER, OTHER] = ["22", "11", "33"].map((h) => `0x${h.repeat(20)}`) as [string, string, string];
const TX = `0x${"ab".repeat(32)}`;
const ID = "00000000-0000-4000-8000-000000000001";
const URL_A = "https://seller.example/v1/x";
const OWN: OwnPurchase = { endpoint_id: ID, payer: PAYER.toUpperCase().replace("0X", "0x"), attempted_at: "2026-11-28T18:01:54Z", delivered: true };

type Opt = { own?: AfterPayDeps["ownPurchase"]; url?: string | null; payer?: string | null; proof?: object };
async function afterPay(o: Opt = {}) {
  const row = { ref: { endpoint_id: "e", resource_id: "r", observatory_id: ID, canonical_url: URL_A, method: "GET", payee_id: `${BASE}:${SELLER}`, catalog_status: "listed", first_seen: null, last_seen: null }, accepts: [] } as never;
  const deps: AfterPayDeps = {
    now: () => new Date("2026-12-28T00:00:00.000Z"),
    proof: async () => ({ found: true, network: BASE, tx: TX, status: "confirmed", block: "1", from: PAYER, to: SELLER, asset: USDC.toLowerCase(), amount: "7000", ambiguous: false, payer_found: null, assets_read: ["USDC"], explorer: null, as_of: "2026-12-28T00:00:00.000Z", ...o.proof }) as never as PaymentRead,
    listingsByUrl: async (u) => (u.startsWith(URL_A) ? [row] : []),
    listingsByTx: async () => [row],
    listingsByPayee: async () => [],
    pastPayees: async () => [],
    delivery: async () => null,
    lastDelivered: async () => ({ pay_to: SELLER, asset: USDC, amount_units: "7000", delivered_at: "2026-11-28T18:01:54Z" }),
    ...(o.own ? { ownPurchase: o.own } : {}),
  };
  return buildAfterPay({ network: BASE, transaction: TX, payer: o.payer ?? null, url: o.url === undefined ? URL_A : o.url, method: null }, deps);
}

test("vet402 自身の公開の購入: 最初にそう言い、する事は自分の番号を探す事。自分の値段とは比べない", async () => {
  const asked: unknown[] = [];
  const out = await afterPay({ own: async (q) => (asked.push(q), OWN) });
  assert.deepEqual(asked, [{ network: BASE, tx: TX }]);
  assert.equal(out.summary.answer, `0.007 USDC moved on Base. This transaction is vet402's own purchase of this URL on 2026-11-28, and content came back. Unless your wallet is ${PAYER}, it is not your payment and says nothing about yours.`);
  assert.equal(out.summary.do, "find_your_hash");
  assert.ok((SUMMARY_DO as readonly string[]).includes("find_your_hash"));
  assert.match(out.summary.next, /PAYMENT-RESPONSE header.* Do not pay again until you have checked it\.$/);
  assert.doesNotMatch(JSON.stringify(out.summary), /did not see the response/);
  assert.equal(out.summary.money.amount_vs_last_price, "not_compared");
  assert.match(out.refund_basis.about, /vet402's own purchase/);
  checkAfterPaymentOutput.parse(JSON.parse(JSON.stringify(out)));
  assert.match(answerText("check_after_payment", out as never), /find_your_hash/);
  const tx = shortTxText(await afterPay({ own: async () => OWN, url: null }), { network: BASE, transaction: TX }, null, false);
  assert.match(tx, /^MONEY MOVED\. DO NOT PAY AGAIN YET\. FIND YOUR OWN TRANSACTION HASH\. 0\.007 USDC moved on Base\. This transaction is vet402's own purchase of a URL in its catalog on 2026-11-28/);
  assert.match((await afterPay({ own: async () => OWN, url: "https://other.example/y" })).summary.answer, /own purchase of a different URL from the one you sent on 2026-11-28/);
  assert.match((await afterPay({ own: async () => ({ ...OWN, delivered: false }) })).summary.answer, /and vet402 does not count it as delivered\./);
});

test("自社の購入だと言うのは、読んだ送金の送り主がその購入の財布の時だけ。ほかは、記録が無い時と 1 文字も違わない", async () => {
  const plain = await afterPay({ own: async () => null });
  const mine = { payer: PAYER, proof: { payer_found: true } };
  assert.deepEqual(await afterPay({ ...mine, own: async () => OWN }), await afterPay({ ...mine, own: async () => null }));
  assert.deepEqual(await afterPay(), plain);
  assert.deepEqual(await afterPay({ own: async () => { throw new Error("down"); } }), plain);
  assert.deepEqual(await afterPay({ own: async () => ({ ...OWN, payer: OTHER }) }), plain);
  assert.deepEqual(await afterPay({ own: async () => ({ ...OWN, payer: null }) }), plain);
  const batch = { proof: { ambiguous: true, to: null, from: null } };
  assert.deepEqual(await afterPay({ ...batch, own: async () => OWN }), await afterPay(batch));
  const several = { proof: { several_transfers: true } };
  assert.deepEqual(await afterPay({ ...several, own: async () => OWN }), await afterPay(several));
  assert.equal(plain.summary.do, "do_not_pay_again");
});

test("payer を渡されていない時: 送り主が自分の財布かを、次の手の最初に確かめさせる", async () => {
  const out = await afterPay();
  assert.ok(out.summary.next.startsWith(`Do not pay again. First see whether ${PAYER} is your wallet. If it is not, this may be another wallet's payment, so look for your own transaction hash. `), out.summary.next);
  assert.doesNotMatch((await afterPay({ payer: PAYER, proof: { payer_found: true } })).summary.next, /is your wallet/);
  assert.match(out.refund_basis.about, /An empty grounds list means/);
});

const accept = (over: object = {}) => ({ scheme: "exact", network: BASE, amount: "2000", asset: USDC, payTo: SELLER, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" }, ...over });
const diagnose = (called: string, resource: string | null, accepts = [accept()]) => {
  const input = { requestedUrl: called, method: "GET" as const, httpStatus: 402, headers: new Headers(), bodyText: JSON.stringify({ x402Version: 2, ...(resource ? { resource: { url: resource } } : {}), accepts }), now: new Date(0), catalog: { listed: true, check_url: "https://vet402.com/api/v1/check?url=x" } };
  return { body: judgeChallenge(input), payable: challengeAcceptsForPay(input) };
};
const resourceRow = (b: ReturnType<typeof judgeChallenge>) => b.checks.find((c) => c.id === "resource_url")!;

test("402 の resource がクエリだけ違う: WARN。何が違うかを言う。承認払いはクエリだけの差なら同じ提示を通す", () => {
  for (const resource of [URL_A, `${URL_A}?from=EUR`]) {
    const { body, payable } = diagnose(`${URL_A}?from=USD`, resource);
    assert.equal(body.verdict, "WARN");
    assert.equal(resourceRow(body).status, "warn");
    assert.match(resourceRow(body).fix, /differs from the URL you asked about in its query string\./);
    assert.match(resourceRow(body).how_to_fix!, /with its query/);
    assert.equal(body.recommended_accept!.payTo, SELLER);
    assert.equal(payable.length, 1);
    assert.equal(payable[0]!.payTo, SELLER);
  }
  assert.equal(diagnose(`${URL_A}?from=USD`, `${URL_A}?from=USD`).body.verdict, "ALLOW");
  const v1 = diagnose(`${URL_A}?from=USD`, null, [accept({ resource: URL_A })]);
  assert.equal(v1.body.verdict, "WARN");
  assert.equal(v1.payable.length, 1);
});

test("402 の resource がほかの所を指す: BLOCK のまま。どこが違うかと、提示を勧めない理由を言う", () => {
  for (const [resource, said] of [["https://else.example/v1/x", /names the host else\.example\./], ["https://seller.example/v2/y", /names another path on the same host\./], ["http://seller.example/v1/x", /names http, not https|names http in place of https\./], ["https://else.example/v1/x?from=USD", /names the host else\.example\./]] as const) {
    const { body } = diagnose(`${URL_A}?from=USD`, resource);
    assert.equal(body.verdict, "BLOCK", resource);
    assert.match(resourceRow(body).fix, said);
    assert.equal(body.recommended_accept, null);
    assert.match(body.accept_note!, /^recommended_accept is null because .*resource URL/);
  }
  assert.match(diagnose(URL_A, URL_A, [accept({ payTo: "nobody" })]).body.accept_note!, /recommended_accept is null because no offer passed/);
});

test("diagnose: 3 つの判定の意味を言い、購入の記録の判定とは違うことがあると言う", () => {
  const { body } = diagnose(URL_A, URL_A);
  for (const word of ["ALLOW here means", "WARN means", "BLOCK means"]) assert.ok(body.what_this_checked.includes(word), word);
  assert.match(body.payment_record, /can differ from this one/);
});

const record = (over: object = {}): BeforePayInput => ({
  recommendation: "ALLOW", not_in_catalog: false, reason_codes: [], reasons: [], pay_to_flags: [], verified_pay_to_by_network: [{ network: BASE, pay_to: SELLER }],
  verified_terms: { pay_to: SELLER, asset: USDC, amount: "7000", decimals: 6, network: BASE, scheme: "exact", verified_at: "2026-12-27T00:00:00.000Z" },
  delivery: { paid_attempts: 3, delivered: 3, settled_not_delivered: 0, window_days: 30 }, ...over,
}) as never;

test("check: 過去の記録と今する事を普通の文で言い、ほかの網の記録があればその網を言う", () => {
  const s = beforePaySummary(record(), { mouth: "rest" });
  assert.match(s.answer, /^Compare the 402 first\. Past purchases: ALLOW\. /);
  const near = (network: string, relation = "other_network") => ({ relation, network, about: "", url: "", method: "GET", last_delivered_at: null, record_url: "", check_url: "" });
  const withOther = record({ related_listings: [near(BASE, "same_host"), near("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp")] });
  const other = beforePaySummary(withOther, {}).answer;
  assert.match(other, / A separate record on Solana is in related_listings\. It is not in the numbers above\. To read it, ask again with network solana\.$/);
  assert.match(beforePaySummary(withOther, { sent: { network: "base" } }).answer, / A separate record on Solana is in related_listings\.$/);
  const odd = beforePaySummary(record({ related_listings: [near("eip155:42161")] }), {}).answer;
  assert.match(odd, /ask again with network eip155:42161\.$/);
  assert.doesNotMatch(s.answer, /separate record/);
});

test("check: 払ってよい時も、送られた条件が店の返した 402 の物である事を条件にする", () => {
  const s = beforePaySummary(record(), { sent: { network: "base", pay_to: SELLER, asset: USDC, amount: "7000" } });
  assert.equal(s.do, "pay");
  assert.match(s.next, /^Pay this one offer, under your own limit, if the terms you sent are from the 402 the seller returned to you\. Terms copied from find_x402_sellers or verified_terms are those of a past purchase\. /);
});

test("短い答え: 網の番号・資産・402 と同じ桁の額を 1 行で言い、クエリは記録に入らないと言う", () => {
  assert.equal(matchLine({ network: BASE, asset: USDC, amount: "7000" }), `In the 402: ${BASE}, asset ${USDC}, amount 7000. Those purchases may have used other query values.`);
  assert.match(matchLine({ network: "eip155:56", asset: "0x8d0d000ee44948fc98c9b98a4fa4921476f08b0d", amount: "7000" })!, /amount 7000000000000000\./);
  assert.equal(matchLine({ network: BASE, asset: "someone's token", amount: "7000" }), null);
  assert.equal(matchLine(null), null);
});

test("call_with: 値が見本だという事と ready の意味を、値の前で言う。元の答えは書き換えない", () => {
  const plain = callWithFromDeclaration({ url: URL_A, method: "GET" }, { declaredSchema: { type: "object", properties: { input: { type: "object", properties: { queryParams: { type: "object", required: ["city"], properties: { city: { type: "string", example: "San Francisco" } } } } } } }, declaredInput: null })!;
  const said = namedUnmarked(plain);
  const keys = Object.keys(said);
  assert.ok(keys.indexOf("about") < keys.indexOf("query"));
  assert.equal(said.about, "These are the seller's example values, so put in your own before you send. ready_with_your_values means every required input is here.");
  assert.equal("about" in plain, false);
  assert.match(namedUnmarked({ ...plain, query: null, body: null }).about!, /^ready is true: you can send this as it is\./);
  assert.match(namedUnmarked({ ...plain, source: "purchase" }).about!, /^vet402 sent these values when it paid, so put in your own\./);
  const out = withShortNotes({ call_with: { ...plain, note: "x" } });
  assert.match(JSON.stringify(out), /"about":"These are the seller's example values/);
});

test("検索: 言い換えた用途で探した時は、近い仕事をする相手かもしれないと言う", () => {
  const said = searchedAs("currency conversion", jobOf("currency conversion").terms);
  assert.deepEqual(said.searched_as, ["exchange rate"]);
  assert.match(said.searched_as_note!, /in place of your words/);
  assert.deepEqual(searchedAs("exchange rate", jobOf("exchange rate").terms), {});
});

test("SDK の頁: ほかの相手へ移ってよいのは、この仕事で may_have_paid が 1 度も出ていない時だけ", () => {
  const text = renderSdkMarkdown();
  assert.match(text, /Try another seller on `not_paid`, unless an earlier call returned `may_have_paid`\./);
  assert.match(text, /one `idempotencyKey` per purchase/);
  assert.match(text, /One free call per seller it checks\./);
});

test("無料の範囲の後: 402 と値段と鍵を同じ 1 文で言い、入口も同じ文を使う", () => {
  const before = process.env.KEYLESS_DAILY_X402;
  process.env.KEYLESS_DAILY_X402 = "1";
  try {
    assert.match(freeRangeSentence(), /Past it, \/api\/v1\/check answers 402 or 429: get a free key, or on 402 pay 0\.002 USDC on Base per call\./);
    assert.match(renderEntryMarkdown(), /on 402 pay 0\.002 USDC on Base per call\./);
    assert.match(renderSdkMarkdown(), /on 402 pay 0\.002 USDC on Base per call\./);
  } finally {
    if (before === undefined) delete process.env.KEYLESS_DAILY_X402;
    else process.env.KEYLESS_DAILY_X402 = before;
  }
});
