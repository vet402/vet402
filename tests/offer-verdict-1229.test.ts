// 渡した 402 の条件が記録と違う時・比べられない時の recommendation と listing_recommendation（presign・batch・MCP check_x402_seller・2026-12-29）。
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforePaySummary, sentOfferFit, type BeforePayInput, type SentTerms } from "@/lib/answer-summary/before-pay";
import { verdictNextStep } from "@/lib/decision/verdict-next-step";
import { offersFit } from "@/lib/answer-summary/offer-fit";
import { OFFER_MISMATCH, OFFER_NOT_CHECKED, OFFER_NOT_CHECKED_NEXT, OFFER_VERDICT_NOTE, withOfferVerdict, withSentOfferVerdict } from "@/lib/answer-summary/offer-verdict";
import { __setCheckSellerCacheForTests, type makeGetCheckSellerCached } from "@/lib/api/check-seller-cache";
import { handleCheckBatch } from "@/lib/api/check-batch-handler";
import { handlePresign, presignSummary } from "@/lib/api/presign-handler";
import { REASON_CODES } from "@/lib/decision/reason-codes";
import { apiDocEndpoints } from "@/lib/docs/api-endpoints-data";
import { checkSellerOutput } from "@/lib/mcp/schemas";
import { checkSeller, registerVet402Tools, type McpDeps } from "@/lib/mcp/tools";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const BASE = "eip155:8453";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const PAY_TO = "0x6246eee0355dd7a93c888fe59e1151388a0cc5a1";
const OTHER = `0x${"d".repeat(40)}`;
const URL_A = "https://seller.example/v1/quote";
const VERDICTS = ["ALLOW", "WARN", "BLOCK", null] as const;
type Verdict = (typeof VERDICTS)[number];
const TERMS = { purchase_id: `${BASE}:0xabc`, pay_to: PAY_TO, asset: USDC, amount: "7000", decimals: 6, network: BASE, scheme: "exact", protocol: "x402", verified_at: "2026-12-25T06:01:44.136Z" };
const good = { scheme: "exact", network: BASE, amount: "7000", asset: USDC, payTo: PAY_TO };
const bad = { recipient: { ...good, payTo: OTHER }, amount: { ...good, amount: "7001" }, asset: { ...good, asset: OTHER }, network: { ...good, network: "eip155:137" }, unreadable: { ...good, amount: "1.5" } };
/** 違うと言えるか、比べていないか。 */
const WORD: Record<keyof typeof bad, string> = { recipient: OFFER_MISMATCH, amount: OFFER_MISMATCH, asset: OFFER_MISMATCH, network: OFFER_NOT_CHECKED, unreadable: OFFER_NOT_CHECKED };

function deps(recommendation: Verdict, record: object = {}): McpDeps {
  return {
    now: () => new Date("2026-12-29T00:00:00.000Z"),
    resolve: async () => ({ resource: { observatory_id: "00000000-0000-4000-8000-0000000000b7", canonical_url: URL_A, method: "GET" }, endpoints: [] }),
    decide: async () => ({
      recommendation, reason_codes: ["l0_pass"], reasons: [],
      facts: { l0: { status: "pass" }, l1: { n_attempts: 1, n_delivered: 1, n_settled: 1, last_attempt_at: null }, l2: { status: "undeclared" }, payees: [`${BASE}:${PAY_TO}`] },
      verified_terms: TERMS, verified_pay_to_by_network: [{ network: BASE, pay_to: PAY_TO, purchase_id: TERMS.purchase_id, verified_at: TERMS.verified_at }],
      scoredAt: "2026-12-29T00:00:00.000Z", freshness: { l0: null, l1: null, l2: null }, spending_halted: false, evidence_age: null, rules_version: "2026-12-27.2", ...record,
    }),
    nearListings: async () => [], lastDeliveries: async () => [], l1Purchases: async () => [], sellerPage: {}, hostExtras: async () => ({}),
  } as unknown as McpDeps;
}
const passthrough = ((fn: () => Promise<unknown>) => async () => fn()) as unknown as Parameters<typeof makeGetCheckSellerCached>[0];
afterEach(() => __setCheckSellerCacheForTests(null));
async function presign(verdict: Verdict, accepts: unknown[], record: object = {}): Promise<Any> {
  __setCheckSellerCacheForTests(passthrough);
  const body = JSON.stringify({ challenge: { x402Version: 2, resource: { url: URL_A }, accepts }, url: URL_A, method: "GET" });
  const res = await handlePresign(new Request("https://vet402.com/api/v1/check/presign", { method: "POST", body }), deps(verdict, record));
  assert.equal(res.status, 200);
  return res.json();
}

test("presign: 合う offer が 1 つも無い ALLOW だけが WARN になる。1 つでも合えばそのまま。元の判定はいつも出る", async () => {
  for (const [name, accept] of Object.entries(bad)) {
    const word = WORD[name as keyof typeof bad];
    const b = await presign("ALLOW", [accept]);
    assert.deepEqual([b.recommendation, b.listing_recommendation, b.reason_codes], ["WARN", "ALLOW", ["l0_pass", word]], name);
    assert.match(b.summary, word === OFFER_MISMATCH ? /^Do not pay this offer before your user decides\. It does not match the record\. .* Past purchases: ALLOW\.$/ : /^Ask your user before you pay this offer\. vet402 has not checked it: .* Past purchases: ALLOW\.$/, name);
    if (word === OFFER_MISMATCH) assert.match(b.next_action, /^Do not pay/, name);
    else assert.equal(b.next_action, OFFER_NOT_CHECKED_NEXT, name);
    const mixed = await presign("ALLOW", [accept, good]);
    assert.deepEqual([mixed.recommendation, mixed.listing_recommendation, mixed.reason_codes, mixed.matching_accepts], ["ALLOW", "ALLOW", ["l0_pass"], [1]], name);
  }
  const all = await presign("ALLOW", Object.values(bad));
  assert.equal(all.recommendation, "WARN");
  assert.match(all.summary, /^Do not pay any of the 5 offers in this 402 before your user decides\. None of them matches the record\./);
  for (const verdict of ["WARN", "BLOCK", null] as const) {
    for (const accepts of [[good], [bad.recipient], Object.values(bad)]) {
      const b = await presign(verdict, accepts);
      assert.deepEqual([b.recommendation, b.listing_recommendation, b.reason_codes], [verdict, verdict, ["l0_pass"]]);
    }
  }
  assert.match(presignSummary([{ terms_match: false, index: 0, reason_codes: ["payee_mismatch"] } as Any], "BLOCK"), /^Do not pay this offer\. It does not match the record, and vet402 answers BLOCK for this URL\./);
});

const input = (recommendation: Verdict, over: Partial<BeforePayInput> = {}): BeforePayInput => ({
  recommendation, not_in_catalog: false, reason_codes: ["l0_pass"], reasons: [], delivery: null, verified_terms: TERMS,
  verified_pay_to_by_network: [{ network: BASE, pay_to: PAY_TO }], pay_to_flags: [], ...over,
});
const RANK = { BLOCK: 0, WARN: 1, ALLOW: 2 } as const;

test("性質: どの判定 × どの条件の組でも、上がらず、下がるのは ALLOW だけで WARN まで。pay と言う答えは下がらない", () => {
  const values = { network: [undefined, BASE, "base", "eip155:137", "xrpl:0", "hedera:mainnet"], pay_to: [undefined, PAY_TO, OTHER], asset: [undefined, USDC, OTHER], amount: [undefined, "0", "6999", "7000", "7001"] };
  let [runs, lowered] = [0, 0];
  for (const recommendation of VERDICTS)
    for (const over of [{}, { verified_terms: null }, { verified_terms: null, verified_pay_to_by_network: [] }, { verified_pay_to_by_network: [] }])
      for (const network of values.network) for (const pay_to of values.pay_to) for (const asset of values.asset) for (const amount of values.amount) {
        runs++;
        const sent: SentTerms = { network, pay_to, asset, amount };
        const i = input(recommendation, over);
        const frozen = JSON.stringify(i);
        const s = beforePaySummary(i, { sent });
        const out = withSentOfferVerdict({ ...i, reason_codes: [...i.reason_codes], reasons: [], next_action: "x" } as Any, sentOfferFit(i, sent), s.next);
        const label = JSON.stringify([recommendation, over, sent]);
        assert.equal(JSON.stringify(i), frozen, "渡した物を書き換えない");
        assert.equal(out.listing_recommendation, recommendation, label);
        if (out.recommendation === recommendation) {
          assert.deepEqual([out.reason_codes, out.reasons, out.next_action], [["l0_pass"], [], "x"], label);
        } else {
          lowered++;
          assert.deepEqual([recommendation, out.recommendation], ["ALLOW", "WARN"], label);
          assert.ok(RANK[out.recommendation as "WARN"] < RANK.ALLOW);
          const fit = sentOfferFit(i, sent);
          const word = fit === "mismatch" ? OFFER_MISMATCH : OFFER_NOT_CHECKED;
          assert.deepEqual([out.reason_codes.at(-1), out.reasons.at(-1).code, out.next_action], [word, word, s.next], label);
          assert.notEqual(s.do, "pay", label);
          assert.equal(s.do === "ask_user", fit === "not_checked", label);
          assert.equal(/has not checked/.test(s.answer), fit === "not_checked", label);
          if (fit === "not_checked") assert.doesNotMatch(s.answer, /not match|differ|Do not pay/, label);
        }
        if (recommendation === "ALLOW" && s.do === "do_not_pay") assert.equal(out.recommendation, "WARN", label);
        if (s.do === "pay") assert.equal(sentOfferFit(i, sent), "match", label);
        if (!pay_to && !(network && asset && amount)) assert.equal(out.recommendation, recommendation, `条件が無い・足りない: ${label}`);
      }
  assert.ok(runs === 4320 && lowered > 0, `${runs} ${lowered}`);
});

async function mcpCheck(verdict: Verdict, args: Record<string, unknown>, record: object = {}): Promise<{ full: Any; text: Any }> {
  const handlers = new Map<string, (args: object) => Promise<Any>>();
  registerVet402Tools({ registerTool: (name: string, _config: unknown, handler: never) => void handlers.set(name, handler) } as never, deps(verdict, record), { unavailable: false });
  const r = await handlers.get("check_x402_seller")!({ url: URL_A, ...args });
  return { full: r.structuredContent, text: JSON.parse(r.content[0].text) };
}

test("MCP check: 合わない条件で ALLOW が WARN になり、text も同じ事を言う。条件なし・足りない・合う時は変わらない", async () => {
  const sent = { network: BASE, pay_to: PAY_TO, asset: USDC, amount: "7000" };
  for (const over of [{ pay_to: OTHER }, { amount: "7001" }, { asset: OTHER }]) {
    const { full, text } = await mcpCheck("ALLOW", { ...sent, ...over });
    assert.deepEqual([full.recommendation, full.listing_recommendation], ["WARN", "ALLOW"]);
    assert.deepEqual([full.reason_codes.at(-1), full.reasons.at(-1).code, full.next_action], [OFFER_MISMATCH, OFFER_MISMATCH, full.summary.next]);
    assert.notEqual(full.summary.do, "pay");
    assert.doesNotMatch(full.summary.answer, /^[^.]*ALLOW/);
    assert.deepEqual([text.recommendation, text.listing_recommendation, text.reasons.at(-1).code], ["WARN", "ALLOW", OFFER_MISMATCH]);
    assert.equal(checkSellerOutput.safeParse(full).success, true);
  }
  const plain = (await mcpCheck("ALLOW", {})).full;
  for (const args of [{ network: BASE }, { pay_to: PAY_TO }, { network: BASE, pay_to: PAY_TO }, sent]) {
    const { full } = await mcpCheck("ALLOW", args);
    assert.deepEqual([full.recommendation, full.listing_recommendation, full.reason_codes, full.next_action], ["ALLOW", "ALLOW", plain.reason_codes, plain.next_action], JSON.stringify(args));
  }
  for (const verdict of ["WARN", "BLOCK"] as const) {
    const { full } = await mcpCheck(verdict, { ...sent, pay_to: OTHER });
    assert.deepEqual([full.recommendation, full.listing_recommendation, full.reason_codes.includes(OFFER_MISMATCH)], [verdict, verdict, false]);
  }
});

async function batch(verdict: Verdict, items: object[], record: object = {}): Promise<Any[]> {
  __setCheckSellerCacheForTests(passthrough);
  const req = new Request("https://vet402.com/api/v1/check/batch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items: items.map((i) => ({ url: URL_A, method: "GET", ...i })) }) });
  const res = await handleCheckBatch(req, { apiKeyId: "k", plan: "pro" } as Any, deps(verdict, record));
  assert.equal(res.status, 200);
  return (await res.json()).items;
}
const flat = ({ payTo, ...rest }: typeof good) => ({ pay_to: payTo, ...rest });

test("batch: offer を全部言う要素は presign と同じ recommendation・listing_recommendation・reason_codes になる", async () => {
  for (const verdict of VERDICTS)
    for (const [name, accept] of Object.entries({ good, cheaper: { ...good, amount: "6999" }, ...bad })) {
      const p = await presign(verdict, [accept]);
      const rows = await batch(verdict, [{ payment_requirements: accept }, flat(accept)]);
      for (const b of rows) {
        assert.deepEqual([b.recommendation, b.listing_recommendation, b.reason_codes], [p.recommendation, p.listing_recommendation, p.reason_codes], `${verdict} ${name}`);
        assert.equal(b.terms_match === "match", p.accepts[0].terms_match, `${verdict} ${name}`);
      }
    }
  const [b] = await batch("ALLOW", [{ payment_requirements: bad.recipient }]);
  assert.deepEqual([b.recommendation, b.listing_recommendation, b.reason_codes, b.terms_match], ["WARN", "ALLOW", ["l0_pass", OFFER_MISMATCH], "payto_unverified"]);
});

test("batch: 条件なし・足りない条件の要素は、合わない要素が隣にあっても、1 字も変わらない", async () => {
  for (const verdict of VERDICTS) {
    const { scheme: _scheme, ...noScheme } = flat(bad.recipient);
    void _scheme;
    const partial = [{ network: BASE }, { pay_to: OTHER }, { network: BASE, pay_to: OTHER, amount: "7001" }, noScheme];
    const rows = await batch(verdict, [{}, { payment_requirements: bad.recipient }, ...partial]);
    const [alone] = await batch(verdict, [{}]);
    assert.equal(JSON.stringify(rows[0]), JSON.stringify(alone));
    assert.deepEqual([alone.recommendation, "listing_recommendation" in alone, "terms_match" in alone], [verdict, false, false]);
    for (const { index: _i, terms_match, terms_reason_codes: _c, ...row } of rows.slice(2)) {
      void [_i, _c];
      const { index: _a, ...plain } = alone;
      void _a;
      assert.equal(JSON.stringify(row), JSON.stringify(plain));
      assert.equal(terms_match, "evidence_unavailable");
    }
  }
});

const POLYGON = "eip155:137";
const POLYGON_USDC = "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359";
const at = (network: string, pay_to: string) => ({ network, pay_to, purchase_id: `${network}:0xabc`, verified_at: TERMS.verified_at });
const onPolygon = { ...good, network: POLYGON, asset: POLYGON_USDC };
const HEDERA = { verified_terms: { ...TERMS, network: "hedera:mainnet", asset: "0.0.0", pay_to: "0.0.5" }, verified_pay_to_by_network: [at("hedera:mainnet", "0.0.5")] };
const NINE: [name: string, accept: typeof good, record: object, fit: "match" | "mismatch" | "not_checked", why?: string][] = [
  ["同じ", good, {}, "match"],
  ["受取先が違う", bad.recipient, {}, "mismatch"],
  ["額が高い", bad.amount, {}, "mismatch"],
  ["同じ網で資産が違う", bad.asset, {}, "mismatch"],
  ["ほかの網で、確かめた受取先が別にある", onPolygon, { verified_pay_to_by_network: [at(BASE, PAY_TO), at(POLYGON, OTHER)] }, "mismatch"],
  ["届いた購入の無い網", onPolygon, {}, "not_checked", "it has no delivered purchase on that network"],
  ["Hedera の額", { ...good, network: "hedera:mainnet", asset: "0.0.0", payTo: "0.0.5" }, HEDERA, "not_checked", "it cannot compare amounts on Hedera or XRPL"],
  ["条件の記録が無い", good, { verified_terms: null, verified_pay_to_by_network: [] }, "not_checked", "it has no terms on record to compare"],
  ["額を比べられない", { ...onPolygon, asset: OTHER }, { verified_pay_to_by_network: [at(BASE, PAY_TO), at(POLYGON, PAY_TO)] }, "not_checked", "it cannot compare the price"],
];

/** 9 つのほかに、同じ口で落としやすい 2 つ。 */
const MORE: typeof NINE = [
  ["XRPL の額", { ...good, network: "xrpl:0", asset: "RLUSD:rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De", payTo: "rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe" }, { verified_terms: null, facts: { l0: { status: "pass" }, l1: { n_attempts: 1, n_delivered: 1, n_settled: 1, last_attempt_at: null }, l2: { status: "undeclared" }, payees: ["xrpl:0:rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe"] } }, "not_checked", "it cannot compare amounts on Hedera or XRPL"],
  ["読めない額", bad.unreadable, {}, "not_checked", "it could not read the offer"],
];

test("9 つの例: 違うのか、比べていないのかを、3 つの口が同じに言う", async () => {
  for (const [name, accept, record, fit, why] of [...NINE, ...MORE]) {
    const p = await presign("ALLOW", [accept], record);
    const [b, f] = await batch("ALLOW", [{ payment_requirements: accept }, flat(accept)], record);
    const { scheme: _s, ...sent } = flat(accept);
    void _s;
    const { full: m, text } = await mcpCheck("ALLOW", sent, record);
    const want = fit === "match" ? ["ALLOW", "ALLOW", ["l0_pass"]] : ["WARN", "ALLOW", ["l0_pass", fit === "mismatch" ? OFFER_MISMATCH : OFFER_NOT_CHECKED]];
    for (const [mouth, x] of Object.entries({ presign: p, batch: b, "batch flat": f, mcp: m, "mcp text": text })) assert.deepEqual([x.recommendation, x.listing_recommendation, x.reason_codes], want, `${mouth}: ${name}`);
    if (fit !== "not_checked") {
      assert.doesNotMatch(p.summary + m.summary.answer, /has not checked/, name);
      continue;
    }
    const lead = `Ask your user before you pay this offer. vet402 has not checked it: ${why}. Past purchases: ALLOW.`;
    assert.equal(p.summary, lead, name);
    assert.ok(m.summary.answer.startsWith(lead), `${name}: ${m.summary.answer}`);
    // 比べる条件が記録に無い ALLOW は、check がもう止める文を出している。presign はそれを弱い文に置き換えない。
    const held = record === HEDERA || (record as { verified_terms?: unknown }).verified_terms === null;
    assert.deepEqual([m.summary.do, m.summary.next, m.next_action, p.next_action], ["ask_user", OFFER_NOT_CHECKED_NEXT, OFFER_NOT_CHECKED_NEXT, held ? verdictNextStep("ALLOW", [], null) : OFFER_NOT_CHECKED_NEXT], name);
    assert.match(m.reasons.at(-1).text, /could not compare the terms you sent with a delivered purchase\. This is no sign against the seller\./);
    assert.doesNotMatch(JSON.stringify([p.summary, p.next_action, m.summary]), /not match|Do not pay|differ/, name);
  }
});

test("届いた条件の無い掲載: 掲載の受取先は、同じ網の offer とだけ比べる（XRPL と Solana の受取先も読む）", async () => {
  const facts = (payee: string) => ({ l0: { status: "pass" }, l1: { n_attempts: 1, n_delivered: 1, n_settled: 1, last_attempt_at: null }, l2: { status: "undeclared" }, payees: [payee] });
  const SOLANA = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
  const rows: [string, string, string][] = [["xrpl:0", "rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe", "rDxNZCDfLxUzeMWGGwsY3sjQT8eoZCf8UJ"], [SOLANA, "BENrLoUbndxoNMUS5JXApGMtNykLjFXXixMtpDwDR9SP", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"], [BASE, PAY_TO, OTHER]];
  for (const [network, payee, other] of rows) {
    const record = { verified_terms: null, verified_pay_to_by_network: [], facts: facts(`${network}:${payee}`) };
    const code = async (accept: object) => {
      const p = await presign("ALLOW", [accept], record);
      const [b] = await batch("ALLOW", [{ payment_requirements: accept }], record);
      assert.deepEqual([b.terms_reason_codes, b.reason_codes], [p.accepts[0].reason_codes, p.reason_codes], network);
      return [p.accepts[0].reason_codes, p.reason_codes.at(-1)];
    };
    const offer = { ...good, network, payTo: payee };
    assert.deepEqual(await code(offer), [["price_unverified"], OFFER_NOT_CHECKED], network);
    assert.deepEqual(await code({ ...offer, payTo: other }), [["payee_mismatch"], OFFER_MISMATCH], network);
    assert.deepEqual(await code({ ...offer, network: "eip155:10", payTo: OTHER }), [["evidence_unavailable"], OFFER_NOT_CHECKED], network);
  }
});

test("複数の offer: 1 つでも合えば合う。違う物が 1 つでもあれば違う。全部比べていなければ、まとめて聞く", async () => {
  const unseen = { ...onPolygon };
  const other = await presign("ALLOW", [unseen, bad.recipient]);
  assert.deepEqual([other.recommendation, other.reason_codes.at(-1)], ["WARN", OFFER_MISMATCH]);
  assert.match(other.summary, /^Do not pay any of the 2 offers/);
  assert.equal((await presign("ALLOW", [unseen, good])).recommendation, "ALLOW");
  const none = await presign("ALLOW", [unseen, { ...unseen, network: "eip155:10" }]);
  assert.equal(none.summary, "Ask your user before you pay any of the 2 offers in this 402. vet402 has not checked them: it has no delivered purchase on that network. Past purchases: ALLOW.");
  const warn = await presign("WARN", [unseen]);
  assert.match(warn.summary, /^Ask your user before you pay this offer\. .* vet402 answers WARN for this URL\.$/);
  assert.deepEqual([warn.recommendation, warn.reason_codes], ["WARN", ["l0_pass"]]);
  assert.match(warn.next_action, /Hold the payment/, "check の止める文は弱めない");
  assert.equal((await presign("BLOCK", [unseen])).summary, "Do not pay this offer. vet402 answers BLOCK for this URL.");
  assert.equal(offersFit([], { verified_terms: null, verified_pay_to_by_network: [] }), "not_checked");
});

test("MCP: 網と受取先だけでも、記録に無い網は「比べていない」、別の受取先は「払わない」", async () => {
  const unseen = (await mcpCheck("ALLOW", { network: POLYGON, pay_to: PAY_TO })).full;
  assert.deepEqual([unseen.recommendation, unseen.reason_codes.at(-1), unseen.summary.do], ["WARN", OFFER_NOT_CHECKED, "ask_user"]);
  const wrong = (await mcpCheck("ALLOW", { network: BASE, pay_to: OTHER })).full;
  assert.deepEqual([wrong.recommendation, wrong.reason_codes.at(-1), wrong.summary.do], ["WARN", OFFER_MISMATCH, "do_not_pay"]);
});

test("条件を受けない読みは変わらない: checkSeller（REST check・decision・plan・承認・find が読む）に新しい欄も語も無い", async () => {
  const out = (await checkSeller(deps("ALLOW"), { url: URL_A, method: "GET" })) as Any;
  assert.equal(out.recommendation, "ALLOW");
  assert.ok(!("listing_recommendation" in out) && !out.reason_codes.includes(OFFER_MISMATCH));
  // 下げる関数を呼ぶのは、条件を受ける 3 つの口だけ。
  const users = ["src/lib/api/presign-handler.ts", "src/lib/mcp/tools.ts", "src/lib/api/check-batch-handler.ts"].map((f) => readFileSync(f, "utf8").match(/[=?] withOfferVerdict\(|\.\.\.withSentOfferVerdict\(/g)?.length);
  assert.deepEqual(users, [1, 1, 1]);
  for (const f of ["src/lib/api/check-handler.ts", "src/lib/find/find-checks.ts", "src/lib/approve/terms.ts"]) assert.doesNotMatch(readFileSync(f, "utf8"), /offer-verdict/, f);
  assert.equal(REASON_CODES.some((r) => r.code === OFFER_MISMATCH), false, "規則が出す語の表は変えない");
  const kept = { recommendation: "ALLOW" as const, reason_codes: ["l0_pass"] };
  assert.deepEqual(withOfferVerdict(kept, null), { ...kept, listing_recommendation: "ALLOW" });
  assert.deepEqual(withOfferVerdict(kept, "match"), { ...kept, listing_recommendation: "ALLOW" });
});

test("説明は 1 つの文: openapi と docs が同じ事を言う", () => {
  const oneLine = (s: string) => s.replace(/\s+/g, " ").replace(/`/g, "");
  assert.equal(oneLine(readFileSync("docs/openapi.yaml", "utf8")).split(OFFER_VERDICT_NOTE).length, 3, "presign と batch");
  for (const path of ["/api/v1/check/presign", "/api/v1/check/batch"]) assert.ok(String(apiDocEndpoints().find((e) => e.path === path)!.note).includes(OFFER_VERDICT_NOTE), path);
  assert.match(readFileSync("src/components/docs/ApiDocsRest.tsx", "utf8"), /id="reason-offer_mismatch"[\s\S]{0,250}id="reason-offer_not_checked"[\s\S]{0,400}\{OFFER_VERDICT_NOTE\}/);
});
