// 網を指定した問いの条件の選び方・presign の先頭・旗の中の WARN・検索の行（2026-12-30）。DB なし。
import { test } from "node:test";
import assert from "node:assert/strict";
import { scopeToNetwork, recordNetworkOf, networkTermsOf, type NetworkTerms } from "@/lib/decision/network-terms";
import { withNetworkCap, NETWORK_NOT_DELIVERED } from "@/lib/answer-summary/network-cap";
import { withOfferVerdict } from "@/lib/answer-summary/offer-verdict";
import { presentDecision } from "@/lib/decision/decide";
import { presignSummary, presignNextActionAfterTermsCheck, PRESIGN_RAIL_NOTE } from "@/lib/api/presign-handler";
import { shortFindText } from "@/lib/short-url/find-answer";
import { shortPurchases } from "@/lib/api/check-answer-notes";
import { pickListingForQueryUrl } from "@/lib/resolve/lookup";
import { rankPayable, type PayWithRecord } from "@/lib/find/pay-with";
import { paidShownCheck, shownCheck } from "@/lib/find/find-checks";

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

test("旗の中の WARN: 切なら同じ物を返す。入なら、名指しの網に配達の無い ALLOW だけを下げる", () => {
  const out = { recommendation: "ALLOW" as const, reason_codes: ["l1_delivered"], reasons: [] };
  const none = scopeToNetwork(decisionOf([row(BASE, "2026-12-28T00:00:00.000Z")]), CELO);
  const both = scopeToNetwork(decisionOf([row(BASE, "2026-12-28T00:00:00.000Z"), row(CELO, "2026-12-21T00:00:00.000Z")]), CELO);
  const same = scopeToNetwork(decisionOf([row(BASE, "2026-12-28T00:00:00.000Z")]), BASE);
  const saved = process.env.VET402_NAMED_NETWORK_CAP;
  try {
    delete process.env.VET402_NAMED_NETWORK_CAP;
    assert.equal(withNetworkCap(out, none, CELO), out);
    process.env.VET402_NAMED_NETWORK_CAP = "on";
    const said = withNetworkCap(out, none, CELO);
    assert.deepEqual([said.recommendation, said.listing_recommendation, said.reason_codes], ["WARN", "ALLOW", ["l1_delivered", NETWORK_NOT_DELIVERED]]);
    assert.deepEqual(out.reason_codes, ["l1_delivered"], "渡した物を書き換えない");
    assert.equal(withOfferVerdict(said, "not_checked").listing_recommendation, "ALLOW", "presign を通っても元の判定が残る");
    assert.equal(withNetworkCap(out, both, CELO), out);
    assert.equal(withNetworkCap(out, same, BASE), out);
    assert.equal(withNetworkCap(out, none, undefined), out);
    for (const recommendation of ["WARN", "BLOCK", null] as const) assert.equal(withNetworkCap({ ...out, recommendation }, none, CELO).recommendation, recommendation);
  } finally {
    if (saved === undefined) delete process.env.VET402_NAMED_NETWORK_CAP;
    else process.env.VET402_NAMED_NETWORK_CAP = saved;
  }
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
});
