// presign: 一致する offer が 0 なら、払えと読める文がどの欄にも出ない（2026-12-28）。
// 網の指定・全チェーン・v1/v2・offer の組み合わせ・判定・next_action の形を全部掛け合わせて見る。
import { afterEach, test } from "node:test";
import { OFFER_NOT_CHECKED_NEXT } from "@/lib/answer-summary/offer-verdict";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { __setCheckSellerCacheForTests, type makeGetCheckSellerCached } from "@/lib/api/check-seller-cache";
import { PRESIGN_CODES, PRESIGN_CODES_TEXT } from "@/lib/api/presign-codes";
import { withLowerAmount } from "@/lib/api/check-answer-notes";
import { handlePresign, presignNextActionAfterTermsCheck, presignSummary, type PresignAcceptResult } from "@/lib/api/presign-handler";
import { NO_RECORD_STEP, verdictNextStep } from "@/lib/decision/verdict-next-step";
import type { NextActionV1Out } from "@/lib/mcp/schemas";
import type { McpDeps } from "@/lib/mcp/tools";
import { SOLANA_MAINNET_NETWORK } from "../packages/sdk/src/terms-match";

const SELLER = "https://api.example.com/v1/weather";
const OBS = "00000000-0000-4000-8000-000000000001";
const EVM = `0x${"22".repeat(20)}`;
const EVM_OTHER = `0x${"33".repeat(20)}`;
const SOL = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const SOL_OTHER = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";
const BASE = "eip155:8453";
/** 網 → [v1 の名前, 資産]。 */
const CHAINS: Record<string, [string, string]> = {
  [BASE]: ["base", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"],
  [SOLANA_MAINNET_NETWORK]: ["solana", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"],
  "eip155:42161": ["arbitrum", "0xaf88d065e77c8cC2239327C5EDb3A432268e5831"],
  "eip155:137": ["polygon", "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359"],
  "eip155:43114": ["avalanche", "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E"],
  "eip155:42220": ["celo", "0xcebA9300f2b948710d2653dD7B07f33A8B32118C"],
  "eip155:56": ["bsc", "0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d"],
  "stellar:pubnet": ["stellar", "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75"],
  "xrpl:0": ["xrpl", "USD"],
  "hedera:mainnet": ["hedera", "0.0.456858"],
};
const payeeOn = (network: string, other = false) => (network.startsWith("eip155:") ? (other ? EVM_OTHER : EVM) : other ? SOL_OTHER : SOL);

type Offer = { network: string; other?: boolean; amount?: string; asset?: string; scheme?: string };
const offerOf = (o: Offer, v: 1 | 2) => {
  const [slug, asset] = CHAINS[o.network]!;
  const common = { scheme: o.scheme ?? "exact", asset: o.asset ?? asset, payTo: payeeOn(o.network, o.other) };
  const amount = o.amount ?? "10000";
  return v === 1 ? { ...common, network: slug, maxAmountRequired: amount, resource: SELLER } : { ...common, network: o.network, amount };
};

/** 記録は network の 1 件だけ。null は購入の記録が無い掲載。 */
function deps(network: string | null, recommendation: "ALLOW" | "WARN" | "BLOCK", catalogued = true): McpDeps {
  const terms = network && {
    purchase_id: `${network}:x`, pay_to: payeeOn(network), asset: CHAINS[network]![1], amount: "10000", decimals: 6, network, scheme: "exact", protocol: "x402",
    verified_at: "2026-12-27T06:30:00.000Z",
  };
  return {
    now: () => new Date("2026-12-28T00:00:00.000Z"),
    resolve: async () => (catalogued ? { resource: { observatory_id: OBS, canonical_url: SELLER, method: "GET" }, endpoints: [] } : { resource: null, endpoints: [] }),
    decide: async () => ({
      recommendation,
      reason_codes: recommendation === "BLOCK" ? ["l0_fail"] : recommendation === "WARN" ? ["l1_not_attempted"] : ["l0_pass", "l1_delivered"],
      reasons: [],
      facts: {
        l0: { status: "pass" }, l1: { n_attempts: 1, n_delivered: 1, n_settled: 1, last_attempt_at: null }, l2: { status: "undeclared" },
        payees: network ? [`${network}:${payeeOn(network)}`] : [],
      },
      verified_terms: terms,
      verified_pay_to_by_network: terms ? [{ network, pay_to: terms.pay_to, purchase_id: terms.purchase_id, verified_at: terms.verified_at }] : [],
      scoredAt: "2026-12-28T00:00:00.000Z", freshness: { l0: null, l1: null, l2: null }, spending_halted: false, evidence_age: null, rules_version: "2026-12-24.2",
    }),
    l1Purchases: async () => [],
    sellerPage: {},
    hostExtras: async () => ({}),
  } as unknown as McpDeps;
}

type Body = Record<string, unknown> & { summary: string; next_action: string; matching_accepts: number[]; accepts: PresignAcceptResult[] };
async function presign(d: McpDeps, offers: Offer[], v: 1 | 2, network?: string, url = SELLER): Promise<Body> {
  const to = `https://vet402.com/api/v1/check/presign${network ? `?network=${encodeURIComponent(network)}` : ""}`;
  const challenge = { x402Version: v, accepts: offers.map((o) => offerOf(o, v)) };
  const res = await handlePresign(new Request(to, { method: "POST", body: JSON.stringify({ url, method: "GET", challenge }) }), d);
  assert.equal(res.status, 200);
  return (await res.json()) as Body;
}

/** 払えと読める文。否定（Do not pay / before you pay）は除く。 */
/** 「利用者に聞いてから」と言う決まった 2 つの文。ほかの「払ってよい」の言い方は、これまで通り 1 つも許さない。 */
const ASKS = ["Ask your user before you pay this offer.", OFFER_NOT_CHECKED_NEXT];
const PAY = /(?<!not )\bpay (?:only|when|if|it|this|now)\b|\b(?:you can|may|safe to|go ahead and) pay\b/i;
const strings = (v: unknown): string[] =>
  typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === "object" ? Object.values(v).flatMap(strings) : [];
const passthrough = ((fn: () => Promise<unknown>) => async () => fn()) as unknown as Parameters<typeof makeGetCheckSellerCached>[0];
afterEach(() => __setCheckSellerCacheForTests(null));

const STOPS = /Do not pay|Hold the payment until a person decides/;
/** 違うと言える語。1 つでもあれば「払わない」、無ければ「比べていないので利用者に聞く」もありうる。 */
const CLEAR = ["payee_mismatch", "price_above_declared", "chain_or_asset_mismatch"];

test("presign: 一致する offer が 0 なら、どの網・版・組み合わせ・判定でも、払えと読める文がどの欄にも無い", async () => {
  __setCheckSellerCacheForTests(passthrough);
  let [none, asked0] = [0, 0];
  const seen = new Set<string>();
  for (const recorded of [BASE, SOLANA_MAINNET_NETWORK, null]) {
    for (const rec of ["ALLOW", "WARN", "BLOCK"] as const) {
      const d = deps(recorded, rec);
      for (const v of [1, 2] as const) {
        for (const asked of [undefined, BASE, SOLANA_MAINNET_NETWORK]) {
          for (const network of Object.keys(CHAINS)) {
            const wrong: Offer[] = [{ network, other: true }, { network, amount: "10001" }, { network, amount: "1.5" }, { network, scheme: "upto" }, { network, asset: "0xdead" }];
            const sets: Offer[][] = [...wrong.map((o) => [o]), [{ network }], wrong, [{ network: SOLANA_MAINNET_NETWORK, other: true }, { network, other: true }]];
            for (const offers of sets) {
              const body = await presign(d, offers, v, asked);
              const label = JSON.stringify({ recorded, rec, v, asked, offers });
              assert.equal(Object.keys(body)[0], "summary", label);
              for (const a of body.accepts) for (const c of a.reason_codes) seen.add(c);
              if (body.matching_accepts.length > 0) continue;
              none++;
              const asks = /^Ask your user before you pay (?:this offer|any of the \d+ offers in this 402)\. vet402 has not checked (?:it|them): /.test(body.summary);
              if (asks) {
                asked0++;
                assert.ok(!body.accepts.some((a: { reason_codes: string[] }) => a.reason_codes.some((c) => CLEAR.includes(c))), label);
                assert.ok(body.next_action === OFFER_NOT_CHECKED_NEXT || STOPS.test(body.next_action), label);
                assert.doesNotMatch(body.summary, /not match|differ/, label);
              } else assert.match(body.next_action, STOPS, label);
              if (rec === "ALLOW") assert.equal((body.reason_codes as string[]).at(-1), asks ? "offer_not_checked" : "offer_mismatch", label);
              if (!asks) assert.match(body.summary, rec === "BLOCK" ? /^Do not pay (?:this offer|any of the \d+ offers in this 402)\. / : /^Do not pay (?:this offer|any of the \d+ offers in this 402)(?: before your user decides)?\. (?:It does not match|None of them matches) the record/, label);
              assert.notEqual(body.recommendation, "ALLOW", label);
              for (const text of strings(body)) assert.doesNotMatch(ASKS.reduce((t, ask) => t.replace(ask, ""), text), PAY, `${label}: ${text}`);
            }
          }
        }
      }
    }
  }
  assert.ok(none > 2000, String(none));
  assert.ok(asked0 > 100 && none - asked0 > 1000, `${asked0} ${none}`);
  for (const code of seen) assert.ok(code in PRESIGN_CODES, code);
  assert.deepEqual([...seen].filter((c) => c !== "chain_or_asset_mismatch").sort(), ["evidence_unavailable", "payee_mismatch", "payee_unverified_on_rail", "price_above_declared", "price_unverified"]);
});

test("presign: check の答えが構造の時も、一致が 0 なら abort", () => {
  const pay: NextActionV1Out = { action_kind: "call_standard_x402", mcp_tool: null, mcp_args: null, sdk_call: null, protect_recommended: false, reason_code: "l0_pass" };
  const row = (codes: string[]): PresignAcceptResult => ({ index: 0, readable: true, scheme: "exact", network: BASE, asset: null, amount: "1", pay_to: EVM, terms_match: false, reason_codes: codes });
  const codes = Object.keys(PRESIGN_CODES).filter((c) => c !== "resource_uncatalogued");
  for (const a of codes) {
    for (const b of codes) {
      for (const rec of ["ALLOW", "WARN", null] as const) {
        const rows = [row([a]), { ...row([b]), index: 1 }];
        assert.equal((presignNextActionAfterTermsCheck(rows, pay, rec) as NextActionV1Out).action_kind, "abort", `${a} ${b} ${rec}`);
        for (const said of [verdictNextStep("ALLOW", []), null]) assert.match(presignNextActionAfterTermsCheck(rows, said, rec) as string, CLEAR.includes(a) || CLEAR.includes(b) ? /^Do not pay/ : /^Show your user the network, pay_to and amount, and pay only if they agree\./, `${a} ${b} ${rec}`);
      }
    }
  }
});

test("presign: 一致がある時の summary は、払ってよい offer の番号と、残りが違う事を言う。WARN と BLOCK を先に言う", async () => {
  __setCheckSellerCacheForTests(passthrough);
  const offers: Offer[] = [{ network: BASE, other: true }, { network: BASE }];
  const allow = await presign(deps(BASE, "ALLOW"), offers, 2);
  assert.deepEqual(allow.matching_accepts, [1]);
  assert.match(allow.summary, /^accepts\[1\] matches the record, and accepts\[0\] does not\. /);
  assert.equal(allow.next_action, withLowerAmount(verdictNextStep("ALLOW", [])));
  assert.match(allow.next_action, /amount \(or lower\)\./);
  const warn = await presign(deps(BASE, "WARN"), offers, 2);
  assert.match(warn.summary, /^accepts\[1\] matches the record, and accepts\[0\] does not\. vet402 answers WARN for this URL, so hold the payment/);
  const block = await presign(deps(BASE, "BLOCK"), offers, 2);
  assert.match(block.summary, /^Do not pay\. vet402 answers BLOCK for this URL\./);
});

test("presign: 記録が無い URL は、比べていないと言い、次の一手は check と同じ文", async () => {
  __setCheckSellerCacheForTests(passthrough);
  const body = await presign(deps(BASE, "ALLOW", false), [{ network: BASE }], 2);
  assert.equal(body.accepts[0]!.terms_match, null);
  assert.match(body.summary, /^vet402 has no listing for this URL, so it compared nothing\. Ask your user/);
  assert.equal(body.next_action, NO_RECORD_STEP);
  assert.ok(!PAY.test(body.summary));
});

test("presign: 送った URL のクエリが掲載に無い時は、check と同じ 1 文を言う", async () => {
  __setCheckSellerCacheForTests(passthrough);
  const same = " Those purchases may have used other query values than yours.";
  assert.ok((await presign(deps(BASE, "ALLOW"), [{ network: BASE }], 2, undefined, `${SELLER}?city=Osaka`)).summary.endsWith(same));
  assert.ok(!(await presign(deps(BASE, "ALLOW"), [{ network: BASE }], 2)).summary.includes(same));
});

test("presign: evidence_age が check と同じ形で付く", async () => {
  __setCheckSellerCacheForTests(passthrough);
  assert.ok("evidence_age" in (await presign(deps(BASE, "ALLOW"), [{ network: BASE }], 2)));
});

test("presign: 理由の語の全部に stop か ask と意味があり、openapi と docs が同じ一覧を載せる", () => {
  const yaml = readFileSync("docs/openapi.yaml", "utf8").replace(/\s+/g, " ").replace(/`/g, "");
  const docs = readFileSync("src/lib/docs/api-endpoints-data.tsx", "utf8");
  for (const [code, { do: act, means }] of Object.entries(PRESIGN_CODES)) {
    assert.ok(act === "stop" || act === "ask", code);
    assert.ok(PRESIGN_CODES_TEXT.includes(`${code} (${act}): ${means}`), code);
    assert.ok(yaml.includes(`${code} (${act}): ${means}`), code);
  }
  assert.ok(docs.includes("PRESIGN_CODES_TEXT"));
});

test("presignSummary: 番号の並べ方", () => {
  const row = (index: number, terms_match: boolean): PresignAcceptResult => ({ index, readable: true, scheme: null, network: null, asset: null, amount: null, pay_to: null, terms_match, reason_codes: [] });
  assert.match(presignSummary([row(0, true)], "ALLOW"), /^accepts\[0\] matches the record\. /);
  assert.match(presignSummary([row(0, true)], null), /ask your user before you pay\.$/);
  assert.match(presignSummary([row(0, true), row(1, true), row(2, false)], "ALLOW"), /^accepts\[0\], accepts\[1\] match the record, and accepts\[2\] does not\. /);
  assert.match(presignSummary([row(0, false)], "ALLOW"), /^Do not pay this offer before your user decides\. It does not match the record\./);
});
