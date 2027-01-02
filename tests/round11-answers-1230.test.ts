// 11 回目の試しで出た、「調べる」側の答えの読み違いを、答えの文で確かめる（2026-12-30）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { proxy } from "@/proxy";
import { NextRequest } from "next/server";
import { networkUnmatchedText } from "@/lib/answer-summary/network-unmatched";
import { beforePaySummary, type BeforePayInput } from "@/lib/answer-summary/before-pay";
import { offerNotCheckedText } from "@/lib/answer-summary/offer-fit";
import { PRESIGN_TERMS_NOTE, presignSummary, type PresignAcceptResult } from "@/lib/api/presign-handler";
import { CHECK_CALL_WITH_NOTE, CHECK_CALL_WITH_NOTE_PAY } from "@/lib/api/check-answer-notes";
import { FIND_HOW_TO_USE } from "@/lib/find/find-help";
import { listingMatchesUse } from "@/lib/find/fit";
import { jobOf, searchedAs, unreadWordsOf } from "@/lib/find/terms";
import { KNOWN_JOBS } from "@/lib/find/topics";
import { shortFindText } from "@/lib/short-url/find-answer";
import { buildAfterPay, type AfterPayDeps } from "@/lib/after-pay/check";
import { urlPrefixAnswerText } from "@/lib/url-prefix/answer";
import type { CheckJson } from "@/lib/verdict/fetch-check";

const [BASE, CELO, XRPL] = ["eip155:8453", "eip155:42220", "xrpl:0"];
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PAY_TO = `0x${"a".repeat(40)}`;
const URL_A = "https://seller.example/api/quote";

test("find words: headlines and news read the same listings, serp reads as search, pump.fun is a job", () => {
  const reuters = { url: "https://news.example/api/search/reuters-articles", description: "Latest Reuters articles: headline, time and link." };
  assert.equal(listingMatchesUse(reuters, "news"), true);
  assert.equal(listingMatchesUse({ ...reuters, description: "Peer reviewed articles by topic." }, "news"), false);
  assert.equal(listingMatchesUse({ ...reuters, description: "Articles of law, not news." }, "news"), false);
  assert.deepEqual(searchedAs("news headlines", jobOf("news headlines").terms).searched_as, ["news"]);
  assert.deepEqual(searchedAs("news", jobOf("news").terms), {});
  assert.deepEqual([jobOf("serp").terms, unreadWordsOf("serp", jobOf("serp"))], [["search"], []]);
  for (const q of ["pump.fun bonding curve", "pumpfun", "bonding curve"]) assert.deepEqual(jobOf(q).terms, ["bonding curve"], q);
  assert.equal(listingMatchesUse({ url: "https://api.example/pumpdotfun-bonding-curve", description: "pump.fun bonding curve state of a token." }, "bonding curve"), true);
  assert.ok(KNOWN_JOBS.includes("bonding curve"));
});

const accept = (index: number, network: string, over: Partial<PresignAcceptResult> = {}): PresignAcceptResult => ({ index, readable: true, scheme: "exact", network, asset: USDC, amount: "2000", pay_to: PAY_TO, terms_match: true, reason_codes: [], ...over });
const NOT = { terms_match: false, reason_codes: ["price_unverified"] };

test("presign: names only the networks in the 402, and says how to ask for another one", () => {
  const vt = { verified_terms: { network: BASE!, asset: USDC }, verified_pay_to_by_network: [] };
  const text = offerNotCheckedText([{ network: XRPL!, asset: "RLUSD", reason_codes: ["price_unverified"] }], vt);
  assert.match(text, /it cannot compare amounts on XRPL\./);
  assert.doesNotMatch(text, /Hedera/);
  const ask = "To pay on another network in it, ask again with network set to that one.";
  assert.ok(presignSummary([accept(0, BASE!), accept(1, CELO!, NOT)], "ALLOW").includes(ask));
  assert.ok(!presignSummary([accept(0, BASE!), accept(1, BASE!, NOT)], "ALLOW").includes(ask), "同じ網の offer だけの時は言わない");
  assert.match(PRESIGN_TERMS_NOTE, /price_unverified: the payTo is one on record/);
  assert.match(offerNotCheckedText([{ network: CELO!, asset: USDC, reason_codes: ["evidence_unavailable"] }], { verified_terms: null, verified_pay_to_by_network: [], network_unmatched: true }), /it has no listing of this URL on that network\./);
});

test("a delivery on a network without a listing: the amount is in the answer", () => {
  const row = { delivered_date: "2026-12-05", pay_to: PAY_TO, amount: "0.002 USDC", tx_hash: "0xabc", explorer_url: "https://celoscan.io/tx/0xabc", record_url: "https://vet402.com/observatory/e/x" };
  const said = networkUnmatchedText({ network_unmatched: true, delivered_on_network: row }, CELO)!;
  assert.match(said.answer, new RegExp(`to payee ${PAY_TO} for 0\\.002 USDC\\.`));
  assert.match(said.next, /and its amount with 0\.002 USDC and your own limit\./);
  assert.match(networkUnmatchedText({ network_unmatched: true, delivered_on_network: { ...row, amount: null } }, CELO)!.next, /its amount with that transaction/);
});

const AT = "2026-12-24T06:01:45.038Z";
const base: CheckJson & BeforePayInput = {
  not_in_catalog: false, recommendation: "ALLOW", reason_codes: ["l1_delivered"], reasons: [], canonical_url: URL_A, method: "GET",
  delivery: { paid_attempts: 1, delivered: 1, settled_not_delivered: 0, window_days: 30 }, verified_terms: null, verified_pay_to_by_network: [], pay_to_flags: [],
  evidence_age: { last_delivered_at: AT }, l1_purchases: [{ attempted_at: AT, network: XRPL, tx_hash: "AB", explorer_url: null }],
  record_url: "https://vet402.com/observatory/e/x",
} as never;
const terms = (network: string) => ({ purchase_id: "p", pay_to: PAY_TO, asset: USDC, amount: "2000", decimals: 6, network, scheme: "exact", protocol: "x402", verified_at: AT });

test("text answer: line 1 of an ALLOW names the network, and says to ask a person when there are no terms", () => {
  const none = urlPrefixAnswerText(base, URL_A, false).split("\n");
  assert.equal(none[0], "ALLOW. Ask a person before you pay, because this record has no terms to compare the 402 with. vet402 paid this URL on XRPL within the 30 day window and content came back.");
  assert.ok(none.includes("Last delivery: 2026-12-24 06:01 UTC on XRPL"));
  assert.ok(none.some((l) => l.startsWith("Price: vet402 paid on XRPL, and that amount cannot be compared")));
  assert.ok(none.some((l) => /^Next: .*Hold the payment until a person decides\./.test(l)));
  const onBase = urlPrefixAnswerText({ ...base, verified_terms: terms(BASE!), l1_purchases: [] } as never, URL_A, false).split("\n");
  assert.equal(onBase[0], "ALLOW. vet402 paid this URL on Base within the 30 day window and content came back.");
  const unknown = urlPrefixAnswerText({ ...base, l1_purchases: [] } as never, URL_A, false).split("\n");
  assert.ok(unknown.includes("Last delivery: 2026-12-24 06:01 UTC"), "網が答えに無ければ言わない");
});

test("summary: a delivery without terms keeps its date and network, and do stays ask_user", () => {
  const s = beforePaySummary(base);
  assert.equal(s.do, "ask_user");
  assert.match(s.answer, /^Ask the person first\. .*Its last delivered purchase was on XRPL on 2026-12-24, and vet402 has no terms of it/);
  assert.equal(s.record.last_delivered_at, AT);
  const other = beforePaySummary({ ...base, other_network_delivery: { network_name: "XRPL", delivered_at: AT, note: "n" } } as never);
  assert.equal(other.record.last_delivered_at, null, "別の網の配達は record に入れない");
});

test("summary.next of pay names the tool for a person to sign, on Base only", () => {
  const sent = (network: string) => ({ network, pay_to: PAY_TO, asset: network === BASE ? USDC : "0xcebA9300f2b948710d2653dD7B07f33A8B32118C", amount: "2000" });
  const on = (n: string) => beforePaySummary({ ...base, verified_terms: { ...terms(n), asset: sent(n).asset } } as never, { sent: sent(n) });
  assert.equal(on(BASE!).do, "pay");
  assert.match(on(BASE!).next, /use the payment approval tool at https:\/\/vet402\.com\/mcp/);
  assert.ok(on(BASE!).next.includes('use safePay in the npm package @vet402/sdk. It compares the 402 with vet402\'s record again and signs at most one payment per call. With fallback: "off" it pays this seller or nobody. The guide: https://vet402.com/docs/safe-pay.md.'));
  const otherAsset = "0x60a3e35cc4ba33e8699b11cfa08cb3788595954c";
  const euro = beforePaySummary({ ...base, verified_terms: { ...terms(BASE!), asset: otherAsset } } as never, { sent: { ...sent(BASE!), asset: otherAsset } });
  assert.equal(euro.do, "pay");
  assert.doesNotMatch(euro.next, /safePay/);
  assert.equal(on(CELO!).do, "pay");
  assert.doesNotMatch(on(CELO!).next, /approval tool|safePay/);
});

test("an asset sent by name is never a match, and a higher amount is still held", () => {
  const vt = terms(BASE!);
  const ask = (over: Record<string, string>, input = {}) => beforePaySummary({ ...base, verified_terms: vt, ...input } as never, { sent: { network: BASE, pay_to: PAY_TO, asset: "USDC", amount: "2000", ...over } as never });
  for (const asset of ["USDC", "usdc"]) {
    const high = ask({ asset, amount: "5000000" });
    assert.equal(high.do, "ask_user");
    assert.match(high.answer, /^Hold this payment\. You sent the asset by name\. Read as the USDC of the last delivered purchase, the amount is higher\. /);
    assert.equal(high.next, "Hold the payment and ask the person. Call again with the asset address written in the 402 you hold. verified_terms.asset is the one vet402 paid with. If they differ, do not pay.");
    for (const amount of ["2000", "1", "0"]) {
      const same = ask({ asset, amount });
      assert.equal(same.do, "compare_first", amount);
      assert.match(same.answer, /^Compare the 402 first\. You sent the asset by name, and any token can carry a name\. /);
      assert.match(same.next, /^Call again with the asset address written in the 402 you hold\. verified_terms\.asset is the one vet402 paid with\./);
    }
  }
  const other = ask({ asset: "EURC", amount: "5000000" });
  assert.deepEqual([other.do, other.answer.includes("The asset you sent is not the asset of its last delivered purchase.")], ["compare_first", true]);
  assert.equal(ask({ pay_to: `0x${"b".repeat(40)}` }).do, "do_not_pay", "受取先の違いが先");
  assert.equal(ask({ asset: USDC, amount: "5000000" }).do, "ask_user");
  assert.equal(ask({ asset: USDC }).do, "pay");
  assert.notEqual(ask({ network: CELO! }).do, "pay");
});

test("/find alone lists the jobs with 200, and a dropped query string is said on line 1", async () => {
  for (const p of ["/find", "/find/"]) {
    const res = await proxy(new NextRequest(`https://vet402.com${p}`));
    assert.equal(res!.status, 200, p);
    assert.match(await res!.text(), /^Jobs vet402 knows: .*news.* searched for none\.\n$/);
  }
  const none = shortFindText({ alternatives: [], no_match: { reason: "no_use_read", closest_jobs: [] } }, "zebra", true).split("\n");
  assert.match(none[0]!, /^NO SELLER FOUND\. The query string was not read, /);
  assert.doesNotMatch(shortFindText({ alternatives: [] }, "zebra", false), /query string/);
});

test("a transaction in vet402's own record that the chain read misses: said as not read now", async () => {
  const tx = `0x${"1".repeat(64)}`;
  const deps = (own: unknown) => ({
    proof: async () => ({ status: "not_found", network: CELO, tx, block: null, from: null, to: null, asset: null, amount: null, explorer: null }),
    listingsByUrl: async () => [], listingsByTx: async () => [], listingsByPayee: async () => [], delivery: async () => null, ownPurchase: async () => own,
  }) as unknown as AfterPayDeps;
  const ask = (own: unknown) => buildAfterPay({ network: CELO!, transaction: tx, url: null, method: null, payer: null } as never, deps(own));
  const known = await ask({ endpoint_id: "e", payer: PAY_TO, attempted_at: "2026-12-05T01:02:03Z", delivered: true, method: "GET", url: URL_A });
  assert.match(known.summary.answer, /^This transaction is in vet402's own purchase record, from 2026-12-05, and content came back\. vet402 could not read it on Celo/);
  assert.deepEqual([known.summary.do, known.summary.money.moved], ["do_not_pay_again_yet", "unknown"]);
  assert.doesNotMatch(JSON.stringify(known), /not found on|may not be indexed/);
  assert.match((await ask(null)).summary.answer, /is not found on Celo yet/);
});

test("the signing sentence leaves out permit2 offers, in check, MCP check and find", () => {
  const permit2 = "with scheme exact, unless extra.assetTransferMethod starts with permit2, you sign an EIP-712 TransferWithAuthorization: to is payTo, value is amount.";
  for (const text of [CHECK_CALL_WITH_NOTE, CHECK_CALL_WITH_NOTE_PAY, FIND_HOW_TO_USE]) {
    assert.ok(text.includes(permit2));
    assert.equal(text.split("TransferWithAuthorization").length, 2);
  }
});
