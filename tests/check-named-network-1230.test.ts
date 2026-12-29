// 網を指定した問いの条件の選び方・presign の先頭・規則 2026-12-30.2・検索の行（2026-12-30）。DB なし。
import { fitInputFirst } from "@/lib/find/input-fit";
import { offerNotCheckedText } from "@/lib/answer-summary/offer-fit";
import { test } from "node:test";
import assert from "node:assert/strict";
import { scopeToNetwork, recordNetworkOf, networkTermsOf, type NetworkTerms } from "@/lib/decision/network-terms";
import { withNetworkCap, NETWORK_NOT_DELIVERED, NETWORK_NOT_DELIVERED_REASON } from "@/lib/answer-summary/network-cap";
import { beforePaySummary } from "@/lib/answer-summary/before-pay";
import { OFFER_MISMATCH, OFFER_NOT_CHECKED, withOfferVerdict, withSentOfferVerdict } from "@/lib/answer-summary/offer-verdict";
import { NAMED_NETWORK_RULES_ROW, rulesVersionAt } from "@/lib/decision/rules-version";
import { REASON_CODES } from "@/lib/decision/reason-codes";
import { FIND_HOW_TO_USE, FIND_HOW_TO_USE_PAY } from "@/lib/find/find-help";
import { vet402BeforePaymentHook } from "../packages/sdk/src/before-payment";
import { withVet402 } from "../packages/middleware/src/facilitator";
import { presentDecision } from "@/lib/decision/decide";
import { presignSummary, presignNextActionAfterTermsCheck, PRESIGN_RAIL_NOTE } from "@/lib/api/presign-handler";
import { shortFindText } from "@/lib/short-url/find-answer";
import { shortPurchases } from "@/lib/api/check-answer-notes";
import { pickListingForQueryUrl } from "@/lib/resolve/lookup";
import { payPickOf, rankPayable, type PayWithRecord } from "@/lib/find/pay-with";
import { paidShownCheck, pickChecked, shownCheck } from "@/lib/find/find-checks";

const BASE = "eip155:8453";
const CELO = "eip155:42220";
const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const NOW = "2026-12-30T00:00:00.000Z";
const terms = (network: string, pay_to: string, verified_at: string) => ({ purchase_id: null, pay_to, asset: "0xa", amount: "1000", decimals: 6 as const, network, scheme: "exact" as const, protocol: "x402" as const, verified_at });
const row = (network: string, at: string, pay = `0x${"1".repeat(40)}`, withTerms = true): NetworkTerms => ({ network, delivered_at: at, observatory_id: "id-1", terms: withTerms ? terms(network, pay, at) : null });
const decisionOf = (rows: NetworkTerms[] | undefined, catalog: string | null = null, vt = rows?.[0]?.terms ?? null) => ({ verified_terms: vt, terms_by_network: rows, scoredAt: NOW, catalog_pay_to: catalog });

test("網の指定なし・最新が聞かれた網: 何も変えない", () => {
  const d = decisionOf([row(BASE, "2026-12-28T00:00:00.000Z"), row(CELO, "2026-12-21T00:00:00.000Z")]);
  for (const asked of [undefined, null, "", "base", BASE]) {
    const s = scopeToNetwork(d, asked);
    assert.equal(s.terms, d.verified_terms);
    assert.equal(s.other, null);
  }
});

test("別名と CAIP-2 は同じ答え。聞かれた網の最後の配達を条件にする", () => {
  const d = decisionOf([row(BASE, "2026-12-28T00:00:00.000Z"), row(SOL, "2026-12-21T00:00:00.000Z", "So1")]);
  assert.deepEqual(scopeToNetwork(d, "solana"), scopeToNetwork(d, SOL));
  assert.equal(scopeToNetwork(d, "solana").terms!.pay_to, "So1");
});

test("30 日の境目: 30 日ちょうどは使い、それより古ければ使わない", () => {
  const at = (iso: string) => scopeToNetwork(decisionOf([row(BASE, "2026-12-28T00:00:00.000Z"), row(CELO, iso)]), CELO);
  assert.notEqual(at("2026-11-30T00:00:00.000Z").terms, null);
  const old = at("2026-11-29T23:59:59.000Z");
  assert.deepEqual([old.terms, old.deliveredHere], [null, false]);
  assert.match(old.other!.note, /on Celo was on 2026-11-29, more than 30 days/);
});

test("同じ受取先が別の網で届いた時は、そう言う。違う受取先の時は言わない", () => {
  const pay = `0x${"Ab".repeat(20)}`;
  const d = [row(CELO, "2026-12-21T00:00:00.000Z", pay.toLowerCase())];
  assert.equal(scopeToNetwork(decisionOf(d, pay), BASE).other!.note, "vet402 has no delivered purchase of this listing on Base. The same recipient delivered on Celo on 2026-12-21.");
  assert.equal(scopeToNetwork(decisionOf(d, `0x${"9".repeat(40)}`), BASE).other!.note, "vet402 has no delivered purchase of this listing on Base. Its last delivered purchase was on Celo on 2026-12-21.");
});

test("前の形で保存した判定: 別の網の条件は出さず、無いとも言わない", () => {
  const s = scopeToNetwork(decisionOf(undefined, null, terms(BASE, "0x1", "2026-12-28T00:00:00.000Z")), CELO);
  assert.equal(s.terms, null);
  assert.equal(s.other!.record_url, null);
  assert.match(s.other!.note, /could not read its purchases on Celo/);
  assert.equal(scopeToNetwork(decisionOf(undefined, null, null), CELO).other, null);
});

test("条件を出さない網（XRPL）は、届いたとは言い、条件は null", () => {
  const s = scopeToNetwork(decisionOf([row(BASE, "2026-12-28T00:00:00.000Z"), row("xrpl:0", "2026-12-21T00:00:00.000Z", "r1", false)]), "xrpl");
  assert.deepEqual([s.terms, s.deliveredHere], [null, true]);
  assert.match(s.other!.note, /Its last delivered purchase on XRPL.* was on 2026-12-21\./);
});

test("内部の欄は配らない。検索の行の網は最新の配達の網。綴りの違う同じ網は 1 つにまとめる", () => {
  const d = { ...decisionOf([row(CELO, "2026-12-21T00:00:00.000Z")]) } as never;
  assert.equal("terms_by_network" in presentDecision(d, { includeScore: false }), false);
  assert.equal("terms_by_network" in presentDecision(d, { includeScore: true }), false);
  assert.equal(recordNetworkOf(d), CELO);
  const rows = networkTermsOf([{ network: "base", endpoint_id: "a", at: "2" }, { network: BASE, endpoint_id: "b", at: "1" }], (r) => ({ terms: null, at: String(r.at) }));
  assert.deepEqual(rows.map((r) => [r.network, r.observatory_id]), [[BASE, "a"]]);
  const c = { recommendation: "ALLOW" as const, reason_codes: [], checked_at: null, newest_delivery_network: CELO };
  assert.equal(shownCheck(c).newest_delivery_network, CELO);
  assert.equal("newest_delivery_network" in paidShownCheck(c), false);
});

const AT = Date.parse(NAMED_NETWORK_RULES_ROW.effectiveAtUtc);
const [BEFORE, AFTER] = [new Date(AT - 1).toISOString(), new Date(AT).toISOString()];

test("規則 2026-12-30.2: 発効の時刻に計算した答えから、名指しの網に配達の無い ALLOW だけを下げる", () => {
  const out = { recommendation: "ALLOW" as const, reason_codes: ["l1_delivered"], reasons: [] };
  const none = scopeToNetwork(decisionOf([row(BASE, "2026-12-28T00:00:00.000Z")]), CELO);
  const both = scopeToNetwork(decisionOf([row(BASE, "2026-12-28T00:00:00.000Z"), row(CELO, "2026-12-21T00:00:00.000Z")]), CELO);
  const same = scopeToNetwork(decisionOf([row(BASE, "2026-12-28T00:00:00.000Z")]), BASE);
  const nothing = scopeToNetwork(decisionOf([]), CELO);
  const unread = scopeToNetwork(decisionOf(undefined, null, terms(BASE, "0x1", "2026-12-28T00:00:00.000Z")), CELO);
  assert.deepEqual([rulesVersionAt(new Date(BEFORE)), rulesVersionAt(new Date(AFTER))], ["2026-12-30.1", "2026-12-30.2"]);
  assert.equal(withNetworkCap(out, none, CELO, BEFORE), out);
  const said = withNetworkCap(out, none, CELO, AFTER);
  assert.deepEqual([said.recommendation, said.listing_recommendation, said.reason_codes, said.reasons.map((r: { code: string }) => r.code)[0]], ["WARN", "ALLOW", ["l1_delivered", NETWORK_NOT_DELIVERED], NETWORK_NOT_DELIVERED]);
  assert.deepEqual(out.reason_codes, ["l1_delivered"], "渡した物を書き換えない");
  for (const [scope, net] of [[both, CELO], [same, BASE], [none, undefined], [none, null], [unread, CELO], [nothing, CELO]] as const) assert.equal(withNetworkCap(out, scope, net, AFTER), out);
  for (const recommendation of ["WARN", "BLOCK", null] as const) assert.equal(withNetworkCap({ ...out, recommendation }, none, CELO, AFTER).recommendation, recommendation);
});

test("網の決まりで WARN になった答えにも、渡した offer の食い違いを足す。ほかの WARN と BLOCK には足さない", () => {
  const capped = { recommendation: "WARN" as const, listing_recommendation: "ALLOW" as const, reason_codes: ["l0_pass", NETWORK_NOT_DELIVERED], reasons: [NETWORK_NOT_DELIVERED_REASON], next_action: { action_kind: "x" } };
  for (const [fit, code, word] of [["mismatch", OFFER_MISMATCH, "terms_mismatch"], ["not_checked", OFFER_NOT_CHECKED, OFFER_NOT_CHECKED]] as const) {
    assert.deepEqual(withOfferVerdict(capped, fit).reason_codes, ["l0_pass", NETWORK_NOT_DELIVERED, code]);
    const said = withSentOfferVerdict(capped, fit, "NEXT");
    assert.deepEqual([said.recommendation, said.listing_recommendation, said.reasons.map((r) => r.code)], ["WARN", "ALLOW", [NETWORK_NOT_DELIVERED, code]]);
    assert.deepEqual([(said.next_action as { action_kind: string }).action_kind, (said.next_action as unknown as { reason_code: string }).reason_code], ["abort", word]);
  }
  assert.equal(withOfferVerdict(capped, null).listing_recommendation, "ALLOW", "offer を比べない時も、記録の判定を WARN で上書きしない");
  for (const other of [{ ...capped, reason_codes: ["l1_stale"] }, { ...capped, recommendation: "BLOCK" as const }]) assert.deepEqual(withSentOfferVerdict(other, "mismatch", "NEXT").reason_codes, other.reason_codes);
});

test("要約: 網の決まりの WARN でも、受取先が違う offer は「払わない」と言う", () => {
  const said = (pay_to: string, over: object = {}) => beforePaySummary({
    recommendation: "WARN", reason_codes: ["l0_pass", NETWORK_NOT_DELIVERED], not_in_catalog: false, pay_to_flags: [], verified_terms: null, verified_pay_to_by_network: [], delivery: null,
    other_network_delivery: { network: BASE, network_name: "Base", delivered_at: NOW, record_url: null, note: "NOTE." }, facts: { payees: [`${CELO}:0x${"1".repeat(40)}`] }, ...over,
  } as never, { sent: { network: CELO, pay_to, asset: "0xa", amount: "1" } });
  const wrong = said(`0x${"2".repeat(40)}`);
  assert.deepEqual([wrong.do, wrong.answer.startsWith("Do not pay this offer.")], ["do_not_pay", true], wrong.answer);
  assert.match(wrong.answer, /vet402 says WARN\./);
  assert.equal(said(`0x${"1".repeat(40)}`).do, "ask_user");
  assert.equal(said(`0x${"2".repeat(40)}`, { reason_codes: ["l1_stale"] }).do, "ask_user", "ほかの WARN の文は変えない");
});

test("l0_fail と並んだ時の止める力: network_not_delivered を足しても、どの理由の組でも弱まらない", async () => {
  const codes = REASON_CODES.filter((c) => c.pattern === undefined && c.code !== "l0_fail" && c.code !== NETWORK_NOT_DELIVERED).map((c) => c.code);
  const stops = async (reason_codes: string[]) => {
    const fetch = (async (input: string | URL | Request) => new URL(String(input)).searchParams.get("network") === null ? Response.json({ recommendation: "BLOCK", reason_codes, accepts: [] }) : Response.json({ error: "invalid_network" }, { status: 400 })) as typeof globalThis.fetch;
    const accept = { scheme: "exact", network: BASE, amount: "1", asset: "0xa", payTo: "0x1" };
    const hook = await vet402BeforePaymentHook({ fetch })({ paymentRequired: { x402Version: 2, resource: { url: "https://a.example/p" }, accepts: [accept] }, selectedRequirements: accept as never });
    const facilitator = { verify: async () => ({ isValid: true }), settle: async () => ({ success: true }) };
    const verified = await withVet402(facilitator, { apiUrl: "https://vet402.test/api/v1", apiKey: "test", mode: "enforce", fetch, timeoutMs: 5000 }).verify({}, { resource: "https://a.example/p", payTo: "0x1", network: BASE });
    return [hook?.abort === true, !verified.isValid];
  };
  let [runs, stopped] = [0, 0];
  for (const first of ["", ...codes]) for (const second of ["", ...codes.slice(codes.indexOf(first) + 1)]) {
    const without = ["l0_fail", first, second].filter((c) => c !== "");
    const before = await stops(without);
    assert.deepEqual(await stops([...without, NETWORK_NOT_DELIVERED]), before, without.join());
    runs++;
    if (before[0]) stopped++;
  }
  console.log(`l0_fail with 0 to 2 other codes: ${runs} sets, ${stopped} stop, the same with network_not_delivered`);
  assert.ok(runs > 700 && stopped > 0 && stopped < runs);
  const block = { recommendation: "BLOCK" as const, reason_codes: ["l0_fail"], reasons: [] };
  assert.equal(withNetworkCap(block, scopeToNetwork(decisionOf([row(BASE, "2026-12-28T00:00:00.000Z")]), CELO), CELO, AFTER), block, "BLOCK には付かないので、サーバーの答えでは並ばない");
});

test("検索: 払う網を名指しした時だけ、その網を判定に渡し、その網で届いた行を判定の語より先に並べる", async () => {
  const rows = ["a", "b", "c", "d"].map((observatoryId) => ({ observatoryId, url: `https://${observatoryId}.example`, resourceKey: observatoryId }) as never);
  const verdict: Record<string, "ALLOW" | "WARN"> = { a: "WARN", b: "ALLOW", c: "ALLOW", d: "WARN" };
  const asked: (string | null | undefined)[] = [];
  const check = async (batch: readonly { observatoryId: string }[], net?: string | null) => (asked.push(net), new Map(batch.map((r) => [r.observatoryId, { recommendation: verdict[r.observatoryId]!, reason_codes: [], checked_at: null }])));
  const order = async (pay: Parameters<typeof pickChecked>[3]) => (await pickChecked(() => rows, 4, check, pay)).rows.map((r) => r.observatoryId).join("");
  assert.equal(await order(null), "bcad");
  assert.deepEqual([...new Set(asked.splice(0))], [null]);
  assert.equal(await order({ network: CELO, deliveredHere: (r) => ["a", "c"].includes(r.observatoryId), takesInput: () => true }), "cabd");
  assert.equal(await order({ network: CELO, deliveredHere: (r) => ["a", "c"].includes(r.observatoryId), takesInput: (r) => ["a", "d"].includes(r.observatoryId) }), "acdb", "その網で届いた → 頼んだ入力を取る → 判定の語");
  assert.deepEqual([...new Set(asked)], [CELO]);
  assert.equal(payPickOf(null, null, null), null);
  assert.ok(FIND_HOW_TO_USE_PAY !== FIND_HOW_TO_USE && FIND_HOW_TO_USE_PAY.includes("pay_with.network as network to /api/v1/check"));
});

test("検索: 判定を読む前の並びも、その網で届いた行 → 頼んだ入力を取る行", () => {
  const rows = [["a", "Screen a company name"], ["b", "Screen a wallet address"], ["c", "Screen a company name"], ["d", "Screen a wallet address"]].map(([observatoryId, description]) => ({ observatoryId: observatoryId!, url: `https://x.example/${observatoryId}`, description: description! }));
  const q = "sanctions screening for a wallet address";
  const order = (pay: { deliveredHere: (r: (typeof rows)[number]) => boolean } | null, ask: string | null = q) => fitInputFirst(ask, rows, pay).map((r) => r.observatoryId).join("");
  assert.deepEqual([order(null), order({ deliveredHere: (r) => "cd".includes(r.observatoryId) }), order({ deliveredHere: (r) => "cd".includes(r.observatoryId) }, null), order(null, null)], ["bdac", "dcba", "cdab", "abcd"]);
  const pick = payPickOf({ network: CELO } as never, new Map([["c", { deliveredOnAsset30d: 1 }]]) as never, q)!;
  assert.deepEqual(rows.map((r) => [pick.deliveredHere(r as never), pick.takesInput(r as never)]), [[false, false], [false, true], [true, false], [false, true]]);
});

test("網ごとの購入が読めない時は、届いた購入が無いとは言わない", () => {
  const unread = scopeToNetwork(decisionOf(undefined, null, terms(BASE, "0x1", "2026-12-28T00:00:00.000Z")), CELO).other!;
  const sent = { network: CELO, asset: "0xa", reason_codes: ["payee_unverified_on_rail"] };
  const text = (other: unknown) => offerNotCheckedText([sent], { verified_terms: null, verified_pay_to_by_network: [], other_network_delivery: other });
  assert.equal(text(unread), "Ask your user before you pay this offer. vet402 has not checked it: it could not read its purchases on Celo.");
  assert.match(text(scopeToNetwork(decisionOf([row(BASE, "2026-12-28T00:00:00.000Z")]), CELO).other), /shows no delivered purchase on that network now/);
});

const blockedOffer = (index: number, network: string, codes = ["price_unverified"]) => ({ ...offer(index, network, false), reason_codes: codes, recommendation: "BLOCK" as const });
test("presign: 網の掲載が BLOCK の offer は、どの offer かを言って止める。残りの offer は別に言う", () => {
  const CHECK_NEXT = "Pay only if what you are about to send matches this record.";
  const both = (accepts: Parameters<typeof presignSummary>[0], next: Parameters<typeof presignNextActionAfterTermsCheck>[1] = CHECK_NEXT, rec: "ALLOW" | "WARN" = "ALLOW") => [presignSummary(accepts, rec, "", [], "GET", CELO_RECORD), presignNextActionAfterTermsCheck(accepts, next, rec, CELO_RECORD)] as const;
  const STOP = "vet402 answers BLOCK for this URL on Celo. Do not pay that offer.";
  assert.deepEqual(both([blockedOffer(0, CELO)]), [STOP, STOP]);
  assert.deepEqual(both([blockedOffer(0, CELO, ["price_above_declared"])]), [`${STOP} accepts[].reason_codes says what differs from the record.`, STOP]);
  assert.deepEqual(both([blockedOffer(0, CELO), blockedOffer(1, CELO)])[1], "vet402 answers BLOCK for this URL on Celo. Do not pay those offers.");
  const hit = both([offer(0, BASE, true), blockedOffer(1, CELO)]);
  for (const text of hit) assert.ok(text!.toString().endsWith("vet402 answers BLOCK for this URL on Celo. Do not pay accepts[1]."), String(text));
  assert.match(hit[0], /^accepts\[0\] matches the record, and accepts\[1\] does not\. If you pay, use accepts\[0\] on Base/);
  const open = both([blockedOffer(0, CELO), offer(1, "eip155:42161", false)]);
  for (const text of open) {
    assert.ok(text!.toString().startsWith("vet402 answers BLOCK for this URL on Celo. Do not pay accepts[0]."), String(text));
    assert.match(String(text), /accepts\[1\]/);
  }
  for (const text of [...hit, ...open]) assert.doesNotMatch(String(text), /no sign against the seller|pay only if they agree/i);
  const structured = { action_kind: "pay", mcp_tool: null, mcp_args: null, sdk_call: null, protect_recommended: false, reason_code: null } as never;
  assert.equal((both([blockedOffer(0, CELO)], structured)[1] as { action_kind: string }).action_kind, "abort");
  assert.equal((both([offer(0, BASE, true), blockedOffer(1, CELO)], structured)[1] as { action_kind: string }).action_kind, "pay");
  assert.match(String(both([blockedOffer(0, CELO), offer(1, BASE, false, "payee_mismatch")], CHECK_NEXT, "WARN")[1]), /Do not pay accepts\[0\]\. Do not pay on the terms in this 402/);
});

const offer = (index: number, network: string, ok: boolean, code = "payee_unverified_on_rail") => ({ index, readable: true, scheme: "exact", network, asset: "0xa", amount: "1", pay_to: "0x1", terms_match: ok, reason_codes: ok ? [] : [code] });
const CELO_RECORD = { verified_terms: { network: CELO, asset: "0xa" }, verified_pay_to_by_network: [{ network: CELO }] };

test("presign の先頭: 網を名指ししたら、その網の offer の答え。別の網の一致で始めない", () => {
  const accepts = [offer(0, BASE, false), offer(11, CELO, true)];
  const s = presignSummary(accepts, "ALLOW", "", [], null, CELO_RECORD, { network: BASE, note: "NOTE." });
  assert.match(s, /^Ask your user before you pay this offer\. .* This is the answer for Base\. NOTE\. The offers on other networks are in accepts\[\]\.$/);
  assert.equal(s.includes("accepts[11]"), false);
  const none = presignSummary([offer(11, CELO, true)], "ALLOW", "", [], null, CELO_RECORD, { network: BASE, note: null });
  assert.match(none, /^Do not pay on Base with this 402\. This 402 has no offer on Base\./);
  assert.match(presignSummary(accepts, "BLOCK", "", [], null, CELO_RECORD, { network: CELO, note: null }), /^Do not pay\. .* This is the answer for Celo\./);
  assert.equal(presignNextActionAfterTermsCheck([], "Pay only if it matches.", "ALLOW", CELO_RECORD, true), "Do not pay. This 402 has no offer on the network you named.");
});

test("presign の先頭: 網の指定が無くても、どの offer なら払ってよいかを言う。offer が 1 つの時の文は変えない", () => {
  const s = presignSummary([offer(0, BASE, false), offer(11, CELO, true)], "ALLOW", "", [], null, CELO_RECORD);
  assert.match(s, /^accepts\[11\] matches the record, and accepts\[0\] does not\. If you pay, use accepts\[11\] on Celo and leave the other offers in this 402\. /);
  assert.equal(presignSummary([offer(0, CELO, true)], "ALLOW", "", [], null, CELO_RECORD), "accepts[0] matches the record. vet402 answers ALLOW for this URL. Your own spending limit is not checked here.");
  assert.match(PRESIGN_RAIL_NOTE, /Ask your user before you pay that offer/);
});

test("短い購入の一覧: 条件の元の購入の行を残す", () => {
  const rows = ["2026-12-28T00:00:00Z", "2026-12-25T00:00:00Z", "2026-12-21T00:00:00Z"].map((attempted_at) => ({ attempted_at }));
  assert.equal(shortPurchases(rows, rows[0]!.attempted_at).length, 1);
  assert.deepEqual(shortPurchases(rows, rows[0]!.attempted_at, "2026-12-21T00:00:00.000Z"), [rows[0], rows[2]]);
});

test("クエリつきの URL も、名指しの網の掲載だけから選ぶ", () => {
  const listing = (observatory_id: string, network: string, canonical_url = "https://a.example/p") => ({ observatory_id, network, canonical_url, method: "GET", resource_id: "a".repeat(64), status: "active", first_seen_key: null });
  const pick = (rows: ReturnType<typeof listing>[], network?: string) => pickListingForQueryUrl("https://a.example/p?chain=solana", "GET", rows, network ? { network } : {})?.observatory_id ?? null;
  assert.equal(pick([listing("b", BASE)]), "b");
  assert.equal(pick([listing("b", BASE)], SOL), null);
  assert.equal(pick([listing("b", BASE), listing("s", SOL)], SOL), "s");
  assert.equal(pick([listing("b", BASE, "https://a.example/p?chain=solana"), listing("s", SOL)], SOL), "s");
});
test("find: その網と資産で届いた行を、実績 0 の行より先に。中の順は変えない", async () => {
  const listing = (observatoryId: string, n: number) => ({ observatoryId, url: `https://${observatoryId}.example/weather`, resourceKey: `${observatoryId}.example/weather`, description: "Weather API", priceAsset: null, priceAmount: "1", network: BASE, delivered30d: n, paidAttempts30d: n, lastAttemptAt: NOW }) as never;
  const record = (deliveredOnAsset30d: number): PayWithRecord => ({ accept: { network: BASE, asset: "0xa", amount: "1", payTo: null, scheme: "exact" }, paidAttemptsOnAsset30d: deliveredOnAsset30d, deliveredOnAsset30d, lastDeliveredOnAssetAt: null, lastDeliveredOnAssetTx: null, lastDeliveredOnAssetNetwork: null });
  const here: Record<string, number> = { a: 0, b: 2, c: 0, d: 1 };
  const out = await rankPayable([listing("a", 40), listing("b", 30), listing("c", 20), listing("d", 10)], {
    excludeUrl: null, job: null, protectRanking: null, cap: 3, payWith: {} as never,
    reader: async (ids) => new Map(ids.map((i) => [i, record(here[i]!)])),
  });
  assert.deepEqual(out.alternatives.map((r) => r.observatoryId), ["b", "d", "a"]);
});

test("/find/<語>: 最後の配達の網を言う。網を読めない答えでは言わない", () => {
  const row = { url: "https://a.example/weather", price_usd: 0.0065, network: BASE, delivered_30d: 2, paid_attempts_30d: 2, last_delivered_at: "2026-12-04T00:00:00.000Z", last_paid_test_at: null, record_url: "https://vet402.com/observatory/e/1", check: { recommendation: "ALLOW" as const }, call_with: { method: "GET", url: "https://a.example/weather", source: "catalog", ready: true } as never };
  assert.match(shortFindText({ alternatives: [{ ...row, last_delivered_network: CELO }] }, "weather", false), /\$0\.0065 on Base\. Last delivered 2026-12-04 on Celo\./);
  assert.match(shortFindText({ alternatives: [row] }, "weather", false), /Last delivered 2026-12-04\. 2 of 2/);
  assert.match(shortFindText({ alternatives: [row] }, "weather", false), /Check before you pay: \S+&network=eip155%3A8453\n/);
  assert.match(shortFindText({ alternatives: [row], pay_with: { network: CELO } }, "weather", false), /Check before you pay: \S+&network=eip155%3A42220\n/);
});
