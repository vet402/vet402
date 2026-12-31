// 網か出品の id を指定した確認は、別の網の購入の日付・宛先・資産・値段を「合うべき条件」として返さない（2026-12-30）。
// 1 つの 402 が 2 つの網を出し、片方の掲載の行に、もう片方の網の購入が付いている場面。TEST_DATABASE_URL 必須。
import { rulesVersionAt } from "@/lib/decision/rules-version";
import { buildJudgment } from "@/lib/judgments/build";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { canonicalUrl, endpointHash, payeeId, resourceId } from "@/lib/ids/canonical";
import { normalizeResourceKey } from "@/lib/observatory/catalog-source";
import { decisionCache } from "@/lib/decision/cache";
import { decide } from "@/lib/decision/decide";
import { mcpDeps } from "@/lib/mcp/deps";
import { checkSeller, safePayPlanOf } from "@/lib/mcp/tools";
import { checkSellerOutput } from "@/lib/mcp/schemas";
import { handleCheck } from "@/lib/api/check-handler";
import { handlePresign } from "@/lib/api/presign-handler";
import { checkBatchAnswerFieldsFromSeller } from "@/lib/api/check-batch-handler";
import { __resetCheckSellerLatencyHelpersForTests } from "@/lib/api/check-seller-cache";
import { urlPrefixAnswerText } from "@/lib/url-prefix/answer";
import { canonicalNetworkId } from "@/lib/observatory/chains";
import { SDN_SNAPSHOT } from "@/lib/payto-flags/ofac-sdn";
import { vet402BeforePay } from "../packages/sdk/src/before-pay";
import { vet402BeforePaymentHook } from "../packages/sdk/src/before-payment";
import { matchDeclaredPayTerms } from "../packages/sdk/src/terms-match";

const TEST_URL = process.env.TEST_DATABASE_URL;
const skip = !TEST_URL || !/localhost|127\.0\.0\.1/.test(TEST_URL);
if (!skip) process.env.DATABASE_URL = TEST_URL;
process.env.PROXY_HEADER_SOURCE = "generic";

const BASE = "eip155:8453";
const CELO = "eip155:42220";
const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const XRPL = "xrpl:0";
const NET = {
  [BASE]: { asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", payTo: `0x${"ba".repeat(20)}`, amount: "10000" },
  [CELO]: { asset: "0xceba9300f2b948710d2653dd7b07f33a8b32118c", payTo: `0x${"ce".repeat(20)}`, amount: "20000" },
  [SOL]: { asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", payTo: "5rB4P9yhYT4BfWKvdy2Duhv6XUwnpqBTe6aJ1uXf35Tg", amount: "30000" },
  [XRPL]: { asset: "RLUSD", payTo: "rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe", amount: "40000" },
} as const;
type Net = keyof typeof NET;

const LISTED = SDN_SNAPSHOT.addresses.find((a) => /^0x/.test(a.address))!.address;
const HOST = "named-network-1230.example";
const LIKE = "00000000-0000-4000-9330-%";
const id = (n: number) => `00000000-0000-4000-9330-${String(n).padStart(12, "0")}`;
const urlOf = (path: string) => `https://${HOST}${path}`;
const db = () => getDb()!;
let seq = 0;

const wipe = async () => {
  await db().execute(sql`DELETE FROM x402_l0_probes WHERE endpoint_id::text LIKE ${LIKE}`);
  await db().execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id::text LIKE ${LIKE}`);
  await db().execute(sql`DELETE FROM x402_endpoints WHERE id::text LIKE ${LIKE}`);
};
async function listing(n: number, path: string, net: Net, probe: "pass" | "fail" = "pass", offers: Net[] = [net], payTo: string = NET[net].payTo) {
  const url = urlOf(path);
  const t = { ...NET[net], payTo };
  const accepts = JSON.stringify(offers.map((n) => ({ scheme: "exact", network: n, asset: NET[n].asset, amount: NET[n].amount, payTo: NET[n].payTo })));
  await db().execute(sql`
    INSERT INTO x402_endpoints (id, resource_key, resource_url, source, method, network, price_asset, pay_to, price_amount, raw_accepts, status, canonical_url, resource_id, endpoint_hash, payee_id, first_seen_at, last_seen_at)
    VALUES (${id(n)}::uuid, ${normalizeResourceKey(url)}, ${url}, ${`src${n}`}, 'GET', ${net}, ${t.asset}, ${t.payTo}, ${t.amount}, ${accepts}::jsonb, 'active',
            ${canonicalUrl(url)!.url}, ${resourceId("GET", url)}, ${endpointHash(url)}, ${payeeId(net, t.payTo)}, now() - interval '90 days', now())`);
  for (const h of [1, 3, 5]) {
    await db().execute(sql`
      INSERT INTO x402_l0_probes (endpoint_id, probed_at, verdict, method, dialect, http_status, has_402_challenge, accepts_valid, price_consistent, metadata_consistent)
      VALUES (${id(n)}::uuid, now() - ${h}::int * interval '1 hour', ${probe}, 'GET', 'x402v2', ${probe === "pass" ? 402 : 500}, ${probe === "pass"}, ${probe === "pass"}, true, true)`);
  }
}
async function delivered(n: number, net: Net, daysAgo: number, payTo: string = NET[net].payTo) {
  const t = { ...NET[net], payTo };
  const tx = `0x${(++seq).toString(16).padStart(64, "3")}`;
  await db().execute(sql`
    INSERT INTO x402_l1_purchases (endpoint_id, status, network, asset, pay_to, tx_hash, http_status_paid, payload_non_empty, settlement_verified, attempted_at, spent_units, amount_units, auth_nonce)
    VALUES (${id(n)}::uuid, 'settled', ${net}, ${t.asset}, ${t.payTo}, ${tx}, 200, true, true, now() - ${daysAgo}::int * interval '1 day', ${t.amount}, ${t.amount}, ${tx})`);
}

/** 買った物に、出品の見本にあるキーが無い（規則 2026-12-30.1 の WARN）。 */
async function missingKeys(n: number) {
  const schema = JSON.stringify({ properties: { output: { properties: { example: { required: ["id"], properties: { id: {}, name: {} } } } } } });
  const live = JSON.stringify({ document: { extensions: { bazaar: { info: { output: { example: { id: "x", name: "x" } } }, schema: JSON.parse(schema) } } } });
  const meta = JSON.stringify({ l2: { missing: ["name"], declarationHash: "ab".repeat(32), responseHash: "cd".repeat(32), reason: "missing_keys", liveOutputExample: { exampleHash: "ab".repeat(32) } }, contentType: "application/json" });
  await db().execute(sql`UPDATE x402_endpoints SET declared_schema = ${schema}::jsonb WHERE id = ${id(n)}::uuid`);
  await db().execute(sql`UPDATE x402_l1_purchases SET l2_schema = 'mismatch', challenge_402 = ${live}::jsonb, raw_response_meta = ${meta}::jsonb WHERE endpoint_id = ${id(n)}::uuid`);
}

type Terms = { network: string; pay_to: string; asset: string; amount: string; verified_at: string };
type Body = Record<string, unknown> & {
  recommendation: string | null; reason_codes: string[]; verified_terms: Terms | null; record_url: string | null;
  evidence_age: { last_delivered_at: string; text: string } | null;
  other_network_delivery?: { network: string; network_name: string; delivered_at: string; record_url: string; note: string };
  listed_terms?: { network: string; pay_to: string };
  summary: { do: string; answer: string; next: string; record: { last_price: string | null; last_paid_to: string | null; last_delivered_at: string | null } };
  next_action: string; l1_purchases: { network: string }[];
  accepts: { terms_match: boolean; recommendation?: string; reason_codes: string[] }[]; listing_recommendation: string | null;
};
let caller = 0;
const fresh = () => { decisionCache.clear(); __resetCheckSellerLatencyHelpersForTests(); };
const ip = () => ({ "x-forwarded-for": `203.0.113.${(++caller % 250) + 1}` });
async function check(path: string, extra = ""): Promise<Body> {
  fresh();
  const res = await handleCheck(new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent(urlOf(path))}${extra}`, { headers: ip() }), mcpDeps(), { completeUrl: true, allowEndpointPin: true });
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.json()) as Body;
}
async function presign(path: string, nets: Net[], network?: string, amounts: Partial<Record<Net, string>> = {}, payTo?: string | Partial<Record<Net, string>>): Promise<Body> {
  fresh();
  const accepts = nets.map((n) => ({ scheme: "exact", network: n, asset: NET[n].asset, amount: amounts[n] ?? NET[n].amount, payTo: (typeof payTo === "string" ? payTo : payTo?.[n]) ?? NET[n].payTo }));
  const res = await handlePresign(
    new Request("https://vet402.com/api/v1/check/presign", { method: "POST", headers: { "Content-Type": "application/json", ...ip() }, body: JSON.stringify({ challenge: { x402Version: 2, accepts }, url: urlOf(path), method: "GET", ...(network ? { network } : {}) }) }),
    mcpDeps(),
  );
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.json()) as Body;
}
async function decision(path: string, network?: string, extra = ""): Promise<Body> {
  fresh();
  const { GET } = await import("@/app/api/v1/resources/[resourceId]/decision/route");
  const rid = resourceId("GET", urlOf(path))!;
  const res = await GET(new NextRequest(`https://vet402.com/api/v1/resources/${rid}/decision?role=payer${network ? `&network=${encodeURIComponent(network)}` : ""}${extra}`, { headers: ip() }), { params: Promise.resolve({ resourceId: rid }) } as never);
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.json()) as Body;
}
/** この答えが「合うべき条件」として言う物に、別の網の値が無い。 */
function onlyOwnTerms(b: Body, own: Net, others: Net[]) {
  if (b.verified_terms) assert.equal(b.verified_terms.network, own);
  if (b.listed_terms) assert.equal(b.listed_terms.network, own);
  const said = JSON.stringify([b.verified_terms, b.listed_terms ?? null, b.summary ?? null, b.next_action ?? null, b.other_network_delivery ?? null]);
  for (const o of others) for (const v of [NET[o].payTo, NET[o].asset]) assert.equal(said.toLowerCase().includes(v.toLowerCase()), false, `${o} ${v} in ${said}`);
}

before(async () => {
  if (skip) return;
  await wipe();
  // both: Celo の掲載に、Celo（9日前）と Base（1日前）の購入が付いている。本番で見つけた形。
  await listing(1, "/both", CELO);
  await delivered(1, CELO, 9);
  await delivered(1, BASE, 1);
  // only-base: Celo の掲載に Base の購入だけ。
  await listing(2, "/only-base", CELO, "pass", [BASE, CELO]);
  await delivered(2, BASE, 1);
  // Solana の掲載に Base の購入だけ。Solana と Base の両方。
  await listing(3, "/sol-only-base", SOL);
  await delivered(3, BASE, 1);
  await listing(4, "/sol-both", SOL);
  await delivered(4, SOL, 9);
  await delivered(4, BASE, 1);
  // 自分の網だけ。
  await listing(5, "/own", CELO);
  await delivered(5, CELO, 1);
  // 同じ URL の 2 つの掲載。Base の側は BLOCK。Celo の側には Base の購入も付いている。
  await listing(6, "/one-blocked", BASE, "fail");
  await listing(7, "/one-blocked", CELO);
  await delivered(7, BASE, 1);
  // 自分の網の最後の配達が 45 日前。
  await listing(8, "/old-own", CELO);
  await delivered(8, CELO, 45);
  await delivered(8, BASE, 1);
  // 両方の網に掲載があり、届いたのは Base だけ（Celo の側の行にも Base の購入）。
  await listing(10, "/pair", BASE);
  await delivered(10, BASE, 2);
  await listing(11, "/pair", CELO);
  await delivered(11, BASE, 1);
  // Base の掲載に両方の網の購入。同じ URL の Celo の掲載は BLOCK。
  await listing(12, "/other-blocked", BASE);
  await delivered(12, CELO, 3);
  await delivered(12, BASE, 1);
  await listing(13, "/other-blocked", CELO, "fail");
  await delivered(13, CELO, 2);
  // 両方の網に掲載があり、どちらも自分の網で届いた。Celo の行には Base の購入も付いている。
  await listing(14, "/pair-both", BASE);
  await delivered(14, BASE, 1);
  await listing(15, "/pair-both", CELO);
  await delivered(15, CELO, 2);
  await delivered(15, BASE, 5);
  // Base だけで届き、同じ URL の Celo の掲載は BLOCK で、Celo では一度も買っていない。
  await listing(18, "/blocked-unbought", BASE, "pass", [BASE, CELO]);
  await delivered(18, BASE, 1);
  await listing(19, "/blocked-unbought", CELO, "fail");
  // Base は ALLOW。同じ URL の Celo の掲載は、買った物にキーが足りないので WARN。
  await listing(20, "/other-warn", BASE);
  await delivered(20, CELO, 3);
  await delivered(20, BASE, 1);
  await listing(21, "/other-warn", CELO);
  await delivered(21, CELO, 2);
  await missingKeys(21);
  // Base で届いた物にキーが足りず、Celo では買っていない。
  await listing(22, "/missing-keys", CELO, "pass", [CELO, BASE]);
  await delivered(22, BASE, 1);
  await missingKeys(22);
  // 最後に買った網（Celo）の、同じ URL の掲載が BLOCK・WARN。
  await listing(23, "/newest-blocked", BASE);
  await delivered(23, BASE, 5);
  await delivered(23, CELO, 1);
  await listing(24, "/newest-blocked", CELO, "fail");
  await listing(25, "/newest-warn", BASE);
  await delivered(25, BASE, 5);
  await delivered(25, CELO, 2);
  await listing(26, "/newest-warn", CELO);
  await delivered(26, CELO, 1);
  await missingKeys(26);
  await listing(31, "/newest-only-blocked", BASE, "pass", [BASE, CELO]);
  await delivered(31, CELO, 1);
  await listing(32, "/newest-only-blocked", CELO, "fail");
  // Celo が主の掲載で、Solana の掲載が BLOCK。Solana で買った物と、買っていない物。
  await listing(27, "/celo-main", CELO);
  await delivered(27, CELO, 5);
  await delivered(27, SOL, 1);
  await listing(28, "/celo-main", SOL, "fail");
  await listing(29, "/celo-main-unbought", CELO);
  await delivered(29, CELO, 1);
  await listing(30, "/celo-main-unbought", SOL, "fail");
  // 同じ URL の Celo の掲載は ALLOW だが、その受取先が公開の制裁の名簿に載っている。
  await listing(16, "/other-flagged", BASE);
  await delivered(16, CELO, 3, LISTED);
  await delivered(16, BASE, 1);
  await listing(17, "/other-flagged", CELO, "pass", [CELO], LISTED);
  await delivered(17, CELO, 2, LISTED);
  // XRPL は、届いていても条件を出さない網。
  await listing(9, "/xrpl", XRPL);
  await delivered(9, XRPL, 9);
  await delivered(9, BASE, 1);
});
after(async () => {
  if (!skip) await wipe();
});

for (const [name, extra] of [["id", `&network=${CELO}`], ["alias", "&network=celo"], ["listing id", `&endpoint=${id(1)}`]] as const) {
  test(`check, ${name}: 両方で届いた掲載は、聞かれた網の最後の配達を条件にする`, { skip }, async () => {
    const b = await check("/both", extra);
    onlyOwnTerms(b, CELO, [BASE]);
    assert.equal(b.verified_terms!.pay_to, NET[CELO].payTo);
    assert.equal(b.verified_terms!.amount, NET[CELO].amount);
    assert.deepEqual([b.summary.record.last_price, b.summary.record.last_paid_to, b.summary.record.last_delivered_at], ["0.02 USDC", NET[CELO].payTo, b.verified_terms!.verified_at]);
    assert.equal(b.other_network_delivery!.network, BASE);
    assert.equal(b.other_network_delivery!.delivered_at.slice(0, 10), b.evidence_age!.last_delivered_at.slice(0, 10));
    assert.equal(b.other_network_delivery!.record_url, b.record_url);
    assert.match(b.evidence_age!.text, /That paid test was on Base\./);
    assert.match(b.summary.answer, /on Celo/);
    assert.match(b.summary.answer, /on Base/);
    assert.ok(b.l1_purchases.some((p) => p.network === CELO), "条件の元の購入の行も出す");
  });
}

test("check: 聞かれた網の配達が無ければ、条件は null で、そう言う。目録の条件は聞かれた網の物", { skip }, async () => {
  for (const [path, own, n] of [["/only-base", CELO, 2], ["/sol-only-base", SOL, 3], ["/one-blocked", CELO, 7]] as const) {
    const name = own === CELO ? "Celo" : "Solana";
    for (const extra of [`&network=${encodeURIComponent(own)}`, `&network=${name.toLowerCase()}`, `&endpoint=${id(n)}`]) {
      const b = await check(path, extra);
      assert.equal(b.verified_terms, null, `${path}${extra}`);
      onlyOwnTerms(b, own, [BASE]);
      assert.equal(b.listed_terms!.pay_to, NET[own].payTo);
      const { last_price, last_paid_to, last_delivered_at } = b.summary.record as Record<string, unknown>;
      assert.deepEqual([last_price, last_paid_to, last_delivered_at], [null, null, null]);
      assert.equal(b.summary.do, "ask_user");
      assert.match(b.summary.answer, new RegExp(`vet402 has no delivered purchase of this listing on ${name}\\.`));
      assert.match(b.other_network_delivery!.note, new RegExp(`no delivered purchase of this listing on ${name}`));
      assert.doesNotMatch(b.next_action, /matches this record/);
    }
  }
});

test("check: Solana と Base の両方で届いた掲載", { skip }, async () => {
  const b = await check("/sol-both", "&network=solana");
  onlyOwnTerms(b, SOL, [BASE]);
  assert.equal(b.verified_terms!.pay_to, NET[SOL].payTo);
});

test("check: 自分の網の配達が 30 日より古い時は、条件にせず日付だけ言う", { skip }, async () => {
  const b = await check("/old-own", "&network=celo");
  assert.equal(b.verified_terms, null);
  assert.equal(b.summary.do, "ask_user");
  assert.match(b.summary.answer, /Its last delivered purchase on Celo was on \d{4}-\d{2}-\d{2}, more than 30 days/);
});

test("check: XRPL は届いた記録が無いとは言わない", { skip }, async () => {
  const b = await check("/xrpl", "&network=xrpl");
  assert.equal(b.verified_terms, null);
  assert.doesNotMatch(JSON.stringify(b.summary), /no delivered purchase of this listing on XRPL/);
  onlyOwnTerms(b, XRPL, [BASE]);
});

test("指定なしと、最新が聞かれた網の時は今までどおり。欄も足さない", { skip }, async () => {
  const plain = await check("/both");
  assert.equal(plain.verified_terms!.network, BASE);
  assert.equal(plain.summary.record.last_paid_to, NET[BASE].payTo);
  assert.equal("other_network_delivery" in plain, false);
  assert.doesNotMatch(plain.evidence_age!.text, /That paid test was on/);
  const own = await check("/own", "&network=celo");
  const ownPlain = await check("/own");
  for (const b of [own, ownPlain]) {
    assert.equal(b.verified_terms!.network, CELO);
    assert.equal("other_network_delivery" in b, false);
  }
  assert.deepEqual([own.evidence_age!.text, own.verified_terms], [ownPlain.evidence_age!.text, ownPlain.verified_terms]);
});

test("知らない網は 400、掲載の無い網は判定なし", { skip }, async () => {
  fresh();
  const bad = await handleCheck(new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent(urlOf("/both"))}&network=nochain`, { headers: ip() }), mcpDeps(), { completeUrl: true });
  assert.equal(bad.status, 400);
  assert.equal(((await bad.json()) as { error: string }).error, "invalid_network");
  const none = await check("/both", "&network=arbitrum");
  assert.deepEqual([none.recommendation, none.verified_terms, none.network_unmatched], [null, null, true]);
});

test("掲載の判定と理由は、網を指定しても変わらない", { skip }, async () => {
  for (const [path, net, n] of [["/both", "celo", 1], ["/only-base", "celo", 2], ["/sol-only-base", "solana", 3], ["/old-own", "celo", 8], ["/one-blocked", "celo", 7]] as const) {
    fresh();
    const direct = (await decide({ role: "payer", observatoryId: id(n), operatorBlacklist: false, skipScore: true } as Parameters<typeof decide>[0]))!;
    for (const b of [await check(path, `&network=${net}`), await decision(path, net)])
      assert.deepEqual([b.listing_recommendation ?? b.recommendation, b.reason_codes.filter((c) => c !== "network_not_delivered")], [direct.recommendation, direct.reason_codes], path);
  }
  assert.equal((await check("/both", "&network=celo")).recommendation, "ALLOW", "場面が ALLOW でなければ、下の presign の試験は何も確かめない");
  assert.equal((await check("/one-blocked", "&network=base")).recommendation, "BLOCK");
});

test("batch: 単体の check と同じ条件", { skip }, async () => {
  fresh();
  const both = (await checkBatchAnswerFieldsFromSeller(mcpDeps(), urlOf("/both"), "GET", CELO)) as unknown as Body;
  onlyOwnTerms(both, CELO, [BASE]);
  assert.equal(both.verified_terms!.pay_to, NET[CELO].payTo);
  assert.equal(both.other_network_delivery!.network, BASE);
  const none = (await checkBatchAnswerFieldsFromSeller(mcpDeps(), urlOf("/only-base"), "GET", CELO)) as unknown as Body;
  assert.equal(none.verified_terms, null);
});

test("decision?network=: SDK が読む欄も、聞かれた網の物だけ。SDK の照合は別の網の条件で通らない", { skip }, async () => {
  const both = await decision("/both", "celo");
  onlyOwnTerms(both, CELO, [BASE]);
  assert.equal(both.verified_terms!.pay_to, NET[CELO].payTo);
  assert.equal(both.other_network_delivery!.network, BASE);
  assert.match(both.evidence_age!.text, /That paid test was on Base\./);
  assert.equal("terms_by_network" in both, false, "内部の欄を配らない");
  const none = await decision("/only-base", CELO);
  assert.equal(none.verified_terms, null);
  const offer = { scheme: "exact", network: CELO, asset: NET[CELO].asset, amount: NET[CELO].amount, payTo: NET[CELO].payTo };
  assert.notEqual(matchDeclaredPayTerms(none as never, offer, { network: CELO }, true), null);
  assert.equal(matchDeclaredPayTerms(both as never, offer, { network: CELO }, true), null);
  assert.deepEqual(matchDeclaredPayTerms(both as never, { ...offer, amount: "20001" }, { network: CELO }, true), ["price_above_declared"]);
  const plain = await decision("/both");
  assert.equal(plain.verified_terms!.network, BASE);
  assert.equal("other_network_delivery" in plain, false);
  assert.equal("terms_by_network" in plain, false);
});

test("presign: 聞かれた網の条件と比べる。その網の配達が無ければ合うとは言わない", { skip }, async () => {
  const both = await presign("/both", [CELO], "celo");
  assert.deepEqual([both.accepts[0]!.terms_match, both.recommendation, both.listing_recommendation], [true, "ALLOW", "ALLOW"]);
  onlyOwnTerms(both, CELO, [BASE]);
  const dear = await presign("/both", [CELO], "celo", { [CELO]: "20001" });
  assert.deepEqual([dear.accepts[0]!.reason_codes, dear.recommendation], [["price_above_declared"], "WARN"]);
  for (const [path, net] of [["/only-base", CELO], ["/sol-only-base", SOL], ["/old-own", CELO]] as const) {
    const b = await presign(path, [net], net);
    assert.deepEqual([b.verified_terms, b.accepts[0]!.terms_match, b.recommendation], [null, false, "WARN"], path);
    assert.equal(b.other_network_delivery!.network, BASE);
  }
  // 聞いた網が Celo なら、402 にある Base の offer は Celo の条件に合わない。
  const cross = await presign("/only-base", [CELO, BASE], "celo");
  assert.equal(cross.accepts.some((a) => a.terms_match), false);
  assert.notEqual(cross.recommendation, "ALLOW");
  assert.deepEqual(cross.accepts[0]!.reason_codes, ["payee_unverified_on_rail"]);
  // Base の offer が Base の記録と合っても、Celo と名指しした答えは ALLOW にならない。名指ししなければ、合う方を言う。
  const pair = await presign("/pair", [CELO, BASE], "celo");
  assert.deepEqual([pair.accepts.map((a) => a.terms_match), pair.recommendation, pair.listing_recommendation], [[false, true], "WARN", "ALLOW"]);
  assert.doesNotMatch(pair.next_action, /^Pay only/);
  const unnamed = await presign("/pair", [CELO, BASE]);
  assert.equal(unnamed.recommendation, "ALLOW");
  assert.match(unnamed.summary as unknown as string, /use accepts\[1\] on Base/);
  // 指定なしは今までどおり、最後の配達（Base）と比べる。
  // 名指しの網の offer が違い、別の網の offer だけが合う時も、ALLOW にしない。
  const dearHere = await presign("/pair-both", [CELO, BASE], "celo", { [CELO]: "20001" });
  assert.deepEqual([dearHere.accepts.map((a) => a.terms_match), dearHere.recommendation, dearHere.reason_codes.includes("offer_mismatch")], [[false, true], "WARN", true]);
  assert.equal((await presign("/pair-both", [CELO, BASE], undefined, { [CELO]: "20001" })).recommendation, "ALLOW", "網の指定が無ければ、合う offer が 1 つあればよい");
  const plain = await presign("/both", [BASE]);
  assert.deepEqual([plain.accepts[0]!.terms_match, plain.verified_terms!.network], [true, BASE]);
  assert.equal("other_network_delivery" in plain, false);
});

test("MCP の check と safe_pay_plan: 型に合い、計画は別の網の受取先を言わない", { skip }, async () => {
  for (const path of ["/both", "/only-base", "/old-own"]) {
    fresh();
    const seller = await checkSeller(mcpDeps(), { url: urlOf(path), network: CELO });
    checkSellerOutput.parse(seller);
    const plan = safePayPlanOf(urlOf(path), seller);
    assert.equal(JSON.stringify(plan).includes(NET[BASE].payTo), false, path);
  }
});

test("記録の頁と同じ文字の答え: 値段と受取先は、その掲載の網の物。別の網の配達は網の名前つき", { skip }, async () => {
  const both = urlPrefixAnswerText((await check("/both", `&endpoint=${id(1)}`)) as never, urlOf("/both"), false);
  assert.match(both, new RegExp(`Price: 0\\.02 USDC on Celo, paid to ${NET[CELO].payTo} \\(the last delivered purchase on Celo\\)`));
  assert.match(both, /Last delivery: .+ UTC on Base/);
  assert.equal(both.includes(NET[BASE].payTo), false);
  const none = urlPrefixAnswerText((await check("/only-base", `&endpoint=${id(2)}`)) as never, urlOf("/only-base"), false);
  assert.match(none, /Price: not known for Celo\./);
  assert.match(none, /Last delivery: .+ UTC on Base/);
  assert.equal(none.includes(NET[BASE].payTo), false);
  const plain = urlPrefixAnswerText((await check("/both")) as never, urlOf("/both"), false);
  assert.match(plain, /Last delivery: .+ UTC on Base\n/);
  assert.match(plain, /\(the last delivered purchase\)/);
});

test("クエリつきの URL でも、名指しの網の答えはクエリの無い時と同じ。別名でも同じ", { skip }, async () => {
  for (const [path, name, caip] of [["/both", "solana", SOL], ["/both", "celo", CELO], ["/only-base", "celo", CELO]] as const) {
    const answers = [];
    for (const query of ["", "?chain=x&address=y"]) for (const net of [name, encodeURIComponent(caip)]) {
      const b = await check(`${path}${query}`, `&network=${net}`);
      answers.push([b.recommendation, b.network_unmatched ?? null, b.verified_terms, b.summary.do, b.record_url]);
    }
    for (const a of answers) assert.deepEqual(a, answers[0], path);
  }
  assert.equal((await check("/both?chain=x", "&network=solana")).recommendation, null);
});

test("presign: 指定した網の offer で決め、別の網の一致で ALLOW にしない", { skip }, async () => {
  const b = await presign("/own", [BASE, CELO], "celo");
  assert.match(b.summary as unknown as string, /^accepts\[1\] matches the record\. .* This is the answer for Celo\./);
  const wrong = await presign("/both", [BASE], "celo");
  assert.match(wrong.summary as unknown as string, /^Ask your user before you pay this offer\. .* This 402 has no offer on Celo\.$/);
  assert.equal(wrong.recommendation, "WARN");
  const none = await presign("/only-base", [BASE, CELO], "celo");
  assert.match(none.summary as unknown as string, /^Ask your user before you pay this offer\. .* This is the answer for Celo\./);
  assert.match(none.summary as unknown as string, /no delivered purchase of this listing on Celo/);
  const plain = await presign("/own", [BASE, CELO]);
  assert.match(plain.summary as unknown as string, /use accepts\[1\] on Celo and leave the other offers/);
  assert.match(String((plain as Record<string, unknown>).terms_note), /payee_unverified_on_rail means/);
});

test("規則 2026-12-30.2: 名指しの網に配達の無い ALLOW は、全部の口で WARN。元の判定は残り、代わりの売り手はその WARN で引く", { skip }, async () => {
  for (const [path, net, want] of [["/only-base", "celo", "WARN"], ["/sol-only-base", "solana", "WARN"], ["/old-own", "celo", "WARN"], ["/both", "celo", "ALLOW"], ["/xrpl", "xrpl", "ALLOW"], ["/only-base", "", "ALLOW"]] as const) {
    const c = await check(path, net && `&network=${net}`);
    const d = await decision(path, net || undefined);
    fresh();
    const [b] = [(await checkBatchAnswerFieldsFromSeller(mcpDeps(), urlOf(path), "GET", net ? canonicalNetworkId(net) : undefined)) as unknown as Body];
    fresh();
    const m = checkSellerOutput.parse(await checkSeller(mcpDeps(), { url: urlOf(path), ...(net ? { network: canonicalNetworkId(net) } : {}) })) as unknown as Body;
    for (const [mouth, x] of Object.entries({ check: c, decision: d, batch: b, mcp: m })) {
      assert.deepEqual([x.recommendation, x.listing_recommendation, x.reason_codes.includes("network_not_delivered"), x.rules_version], [want, want === "WARN" ? "ALLOW" : undefined, want === "WARN", rulesVersionAt(new Date())], `${mouth} ${path} ${net}`);
    }
    if (want === "WARN") {
      assert.equal(c.summary.do, "ask_user");
      assert.equal((d.reasons as { code: string }[]).at(-1)!.code, "network_not_delivered");
      assert.equal(safePayPlanOf(urlOf(path), m as never).pay_original, false);
    }
  }
});

test("decision: allow_without_l1=true を渡した問いは、その網の配達が無い事では下げない。条件は出さない", { skip }, async () => {
  const b = await decision("/only-base", "celo", "&allow_without_l1=true");
  assert.deepEqual([b.recommendation, b.verified_terms, b.reason_codes.includes("network_not_delivered")], ["ALLOW", null, false]);
});

test("代わりの売り手は、下げた後の判定で引く（MCP と decision）", { skip }, async () => {
  const asked: (string | null)[] = [];
  const deps = { ...mcpDeps(), verdictAlternativesIndex: async () => (asked.push("read"), null) };
  for (const [net, reads] of [[CELO, 1], [undefined, 0]] as const) {
    fresh();
    asked.length = 0;
    await checkSeller(deps as never, { url: urlOf("/only-base"), ...(net ? { network: net } : {}) });
    assert.equal(asked.length, reads, String(net));
  }
  const src = readFileSync("src/app/api/v1/resources/[resourceId]/decision/route.ts", "utf8");
  assert.match(src, /wantsVerdictAlternatives\(shown\.recommendation\)/);
  assert.match(src, /recommendation: shown\.recommendation,/);
});

test("presign（網の指定なし）: 同じ URL の Celo の掲載が BLOCK なら、Celo の offer を合うと言わない", { skip }, async () => {
  assert.equal((await check("/other-blocked", "&network=celo")).recommendation, "BLOCK");
  assert.equal((await check("/other-blocked")).recommendation, "ALLOW");
  const b = await presign("/other-blocked", [CELO]);
  assert.deepEqual([b.accepts[0]!.terms_match, b.recommendation, b.listing_recommendation], [false, "WARN", "ALLOW"]);
  const STOP = "vet402 answers BLOCK for this URL on Celo. Do not pay that offer.";
  const SOFT = /matches the record|Pay only|no sign against the seller|pay only if they agree/i;
  assert.deepEqual([b.summary, b.next_action, b.accepts[0]!.recommendation, b.matching_accepts], [STOP, STOP, "BLOCK", []]);
  // 違う所の語は残す。
  const dear = await presign("/other-blocked", [CELO], undefined, { [CELO]: "20001" });
  const stranger = await presign("/other-blocked", [CELO], undefined, {}, `0x${"9".repeat(40)}`);
  const unbought = await presign("/blocked-unbought", [CELO]);
  for (const [x, code] of [[dear, "price_above_declared"], [stranger, "payee_"], [unbought, "payee_unverified_on_rail"]] as const) {
    assert.ok(x.accepts[0]!.reason_codes.some((c) => c.startsWith(code)), `${code}: ${x.accepts[0]!.reason_codes}`);
    assert.deepEqual([x.accepts[0]!.terms_match, x.accepts[0]!.recommendation, x.next_action, x.recommendation], [false, "BLOCK", STOP, "WARN"], code);
    assert.ok(String(x.summary).startsWith(STOP), String(x.summary));
    assert.doesNotMatch(JSON.stringify([x.summary, x.next_action]), SOFT);
  }
  // offer が複数: 払ってよい offer と、止める offer を分けて言う。
  for (const path of ["/other-blocked", "/blocked-unbought"]) {
    const two = await presign(path, [CELO, BASE]);
    assert.deepEqual([two.accepts.map((a) => [a.terms_match, a.recommendation]), two.recommendation, two.matching_accepts], [[[false, "BLOCK"], [true, undefined]], "ALLOW", [1]], path);
    for (const text of [two.summary, two.next_action]) assert.ok(String(text).includes("vet402 answers BLOCK for this URL on Celo. Do not pay accepts[0]."), String(text));
    assert.match(String(two.summary), /^accepts\[1\] matches the record, and accepts\[0\] does not\. If you pay, use accepts\[1\] on Base/);
  }
  const other = await presign("/other-blocked", [CELO, SOL]);
  assert.match(String(other.summary), /^vet402 answers BLOCK for this URL on Celo\. Do not pay accepts\[0\]\. For accepts\[1\]: Ask your user/);
  assert.doesNotMatch(JSON.stringify([other.summary, other.next_action]), SOFT);
  const own = await check("/other-flagged", "&network=celo");
  assert.deepEqual([own.recommendation, (own.pay_to_flags as unknown[]).length], ["BLOCK", 1]);
  // 判定の一貫性の検査（judge）を通り、名指しの網の答えも 200 の BLOCK のまま。止めた理由はこの語だけ。
  assert.deepEqual((own.reasons as { code: string; effect: string }[]).filter((r) => r.effect === "sets_block").map((r) => r.code), ["pay_to_on_public_sanctions_list"]);
  const flagged = await presign("/other-flagged", [CELO], undefined, {}, LISTED);
  assert.deepEqual([flagged.accepts[0]!.terms_match, flagged.recommendation], [false, "BLOCK"], "制裁の印のある受取先も、合うと言わない");
  assert.deepEqual([(await check("/other-warn")).recommendation, (await check("/other-warn", "&network=celo")).recommendation], ["ALLOW", "WARN"]);
  const held = await presign("/other-warn", [CELO]);
  assert.deepEqual([held.accepts[0]!.terms_match, held.accepts[0]!.recommendation, held.recommendation], [false, undefined, "WARN"], "その網の掲載が WARN なら、合うと言わない。BLOCK とも言わない");
  // 掲載は WARN のまま、402 の受取先だけが公開の一覧に在る時は、応答の判定も BLOCK。
  const lifted = await presign("/other-warn", [CELO], undefined, {}, LISTED);
  assert.deepEqual([lifted.accepts[0]!.recommendation, lifted.accepts[0]!.terms_match, lifted.recommendation], ["BLOCK", false, "BLOCK"]);
  assert.ok(lifted.accepts[0]!.reason_codes.includes("pay_to_on_public_sanctions_list"));
  // 払える offer と、一覧に在る受取先の offer が並ぶ 402。文も次の一手も「払わない」だけを言う。
  const mixed = await presign("/both", [BASE, CELO], undefined, {}, { [CELO]: LISTED });
  const stop = "Do not pay this 402. The recipient in accepts[1] matches an entry on a public sanctions list vet402 reads (OFAC SDN digital currency addresses).";
  assert.deepEqual([mixed.accepts[0]!.terms_match, mixed.recommendation, mixed.listing_recommendation, mixed.summary, mixed.next_action], [true, "BLOCK", "ALLOW", stop, `${stop} Tell your user.`]);
  assert.ok((mixed.reason_codes as string[]).includes("pay_to_on_public_sanctions_list"));
  assert.deepEqual((mixed.reasons as { code: string }[]).map((r) => r.code).includes("pay_to_on_public_sanctions_list"), true);
  const good = await presign("/both", [CELO]);
  assert.deepEqual([good.accepts[0]!.terms_match, good.recommendation], [true, "ALLOW"], "その網の掲載が ALLOW なら、今までどおり合う");
});

const TWINS: [path: string, own: Net, twin: Net, verdict: "WARN" | "BLOCK", ownBought: boolean][] = [
  ["/newest-blocked", BASE, CELO, "BLOCK", true],
  ["/newest-only-blocked", BASE, CELO, "BLOCK", false],
  ["/newest-warn", BASE, CELO, "WARN", true],
  ["/celo-main", CELO, SOL, "BLOCK", true],
  ["/celo-main-unbought", CELO, SOL, "BLOCK", true],
];
const NAME: Record<string, string> = { [BASE]: "Base", [CELO]: "Celo", [SOL]: "Solana" };

test("presign（網の指定なし）: 最後に買った網の掲載が ALLOW でなければ、その網の offer を合うと言わない", { skip }, async () => {
  for (const [path, own, twin, verdict, ownBought] of TWINS) {
    assert.deepEqual([(await check(path)).recommendation, (await check(path, `&network=${twin}`)).recommendation], ["ALLOW", verdict], path);
    const one = await presign(path, [twin]);
    assert.deepEqual([one.accepts[0]!.terms_match, one.accepts[0]!.recommendation, one.recommendation], [false, verdict === "BLOCK" ? "BLOCK" : undefined, "WARN"], path);
    assert.doesNotMatch(JSON.stringify([one.summary, one.next_action]), /matches the record|Pay only/, path);
    if (verdict === "BLOCK") {
      assert.equal(one.next_action, `vet402 answers BLOCK for this URL on ${NAME[twin]}. Do not pay that offer.`, path);
      assert.ok(one.accepts[0]!.reason_codes.every((c) => ["l0_fail", "payee_unverified_on_rail"].includes(c)), `${path}: ${one.accepts[0]!.reason_codes}`);
    }
    const two = await presign(path, [twin, own]);
    assert.deepEqual([two.accepts.map((a) => a.terms_match), two.recommendation], [[false, ownBought], ownBought ? "ALLOW" : "WARN"], path);
    if (ownBought) assert.match(String(two.summary), new RegExp(`use accepts\\[1\\] on ${NAME[own]}`));
  }
  // BLOCK の理由は、その網の判定の語。
  assert.deepEqual((await presign("/newest-blocked", [CELO])).accepts[0]!.reason_codes, ["l0_fail"]);
});

test("網の指定が無い check・decision・batch・MCP・文字の答え: 最後に買った網の掲載が ALLOW でなければ、その網の条件を合うべき条件に出さない", { skip }, async () => {
  for (const [path, own, twin, verdict, ownBought] of TWINS.filter(([p]) => p !== "/celo-main-unbought")) {
    const c = await check(path);
    const d = await decision(path);
    fresh();
    const b = (await checkBatchAnswerFieldsFromSeller(mcpDeps(), urlOf(path), "GET", undefined)) as unknown as Body;
    fresh();
    const m = checkSellerOutput.parse(await checkSeller(mcpDeps(), { url: urlOf(path) })) as unknown as Body;
    const step = `vet402 answers ${verdict} for this URL on ${NAME[twin]}.`;
    for (const [mouth, x] of Object.entries({ check: c, decision: d, batch: b, mcp: m })) {
      const at = `${mouth} ${path}`;
      assert.equal(x.recommendation, "ALLOW", `${at}: 判定の語は変えない`);
      assert.equal(x.verified_terms?.network ?? null, ownBought ? own : null, at);
      assert.equal(x.other_network_delivery?.network, twin, at);
      assert.ok(x.other_network_delivery!.note.includes(step), `${at}: ${x.other_network_delivery!.note}`);
      onlyOwnTerms(x, own, [twin]);
    }
    const daily = (await buildJudgment(resourceId("GET", urlOf(path))!)) as { recommendation: string; verified_terms: Terms | null };
    assert.deepEqual([daily.recommendation, daily.verified_terms?.network ?? null], ["ALLOW", ownBought ? own : null], `日次の判定 ${path}`);
    assert.ok(c.summary.answer.includes(step), `${path}: ${c.summary.answer}`);
    if (!ownBought) assert.equal(c.summary.do, "ask_user");
    const text = urlPrefixAnswerText(c as never, urlOf(path), false);
    assert.ok(text.includes(step), text);
    assert.equal(text.includes(NET[twin].payTo), false, path);
    assert.equal(JSON.stringify(safePayPlanOf(urlOf(path), m as never)).includes(NET[twin].payTo), false, path);
  }
  // 同じ URL の別の掲載が ALLOW の時は、今までどおり最後に買った網の条件。
  const same = await check("/other-flagged");
  assert.equal(same.other_network_delivery, undefined);
});

test("find: pay_network の網に同じ URL の別の掲載があれば、厳しい方の判定。掲載が無ければ判定なし", { skip }, async () => {
  const { checkFindRows } = await import("@/lib/find/find-checks");
  const row = (n: number, path: string, network: Net) => ({ observatoryId: id(n), url: urlOf(path), method: "GET", network }) as never;
  const ask = async (n: number, path: string, network: Net, pay: Net | null) => { fresh(); return (await checkFindRows([row(n, path, network)], pay)).get(id(n))!.recommendation; };
  assert.deepEqual([await ask(23, "/newest-blocked", BASE, null), await ask(23, "/newest-blocked", BASE, CELO), await ask(25, "/newest-warn", BASE, CELO)], ["ALLOW", "BLOCK", "WARN"]);
  assert.equal(await ask(24, "/newest-blocked", CELO, BASE), "BLOCK", "行の掲載の BLOCK は、払う網の掲載が ALLOW でも残る");
  assert.equal(await ask(1, "/both", CELO, BASE), null, "Base に掲載が無い URL は、check?network=base と同じく判定なし");
  assert.equal((await check("/both", "&network=base")).recommendation, null);
  assert.equal(await ask(23, "/newest-blocked", SOL, CELO), "BLOCK", "この行の網に掲載が無くても、払う網の掲載の判定（check?network= と同じ）");
  assert.equal(await ask(23, "/newest-blocked", BASE, SOL), null, "払う網に掲載が無ければ、この行の網の判定で埋めない");
});

test("足りないキー・別の売り手・網の話が重なっても、最初の答えは 2,000 トークン以内で、文が食い違わない", { skip }, async () => {
  const c = await check("/missing-keys", "&network=celo");
  assert.deepEqual([c.recommendation, c.reason_codes.includes("l2_example_mismatch"), c.verified_terms, c.summary.do], ["WARN", true, null, "ask_user"]);
  assert.match(c.summary.answer, /vet402 has no delivered purchase of this listing on Celo\./);
  assert.doesNotMatch(JSON.stringify([c.summary, c.next_action]), /Pay only|on Base for|pay when/i);
  assert.equal(JSON.stringify([c.summary, c.next_action]).includes(NET[BASE].payTo), false);
  fresh();
  const { POST } = await import("@/app/api/mcp/pay/route");
  const res = await POST(new Request("https://vet402.com/api/mcp/pay", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...ip() }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "check_x402_seller", arguments: { url: urlOf("/missing-keys"), network: "celo" } } }) }) as never);
  const raw = await res.text();
  const { result } = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { result: { structuredContent?: Body; content: { text: string }[] } };
  const first = result.structuredContent ?? (JSON.parse(result.content[0]!.text) as Body);
  assert.deepEqual([first.recommendation, first.summary.do], ["WARN", "ask_user"]);
  // 1 トークン 3.3 文字の、多めに出る見積り（tests/mcp-pay-entry-1229.test.ts と同じ）。
  const chars = JSON.stringify(first).length;
  assert.ok(chars / 3.3 <= 2000, String(chars));
  if (process.env.SHOW_SIZES) console.log(JSON.stringify({ mcp_pay: chars, check: JSON.stringify(c).length, check_plain: JSON.stringify(await check("/missing-keys")).length, summary: first.summary }));
});

test("BLOCK の網の offer: SDK の払う前の関門と MCP の答えは、払う側に倒れない", { skip }, async () => {
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    return handlePresign(new Request(req.url, { method: "POST", headers: { "Content-Type": "application/json", ...ip() }, body: await req.text() }), mcpDeps());
  }) as typeof globalThis.fetch;
  const offerOn = (n: Net, over: object = {}) => ({ scheme: "exact", network: n, asset: NET[n].asset, amount: NET[n].amount, payTo: NET[n].payTo, ...over });
  // 選んだ offer を渡さない client でも、最後に買った網の掲載が ALLOW でなければ止まる。
  for (const [path, , twin, verdict] of TWINS) {
    fresh();
    const said = await vet402BeforePaymentHook({ fetch, apiBase: "https://vet402.com/api/v1" })({ paymentRequired: { x402Version: 2, resource: { url: urlOf(path) }, accepts: [offerOn(twin)] } } as never);
    assert.equal(said?.abort, true, path);
    // WARN の網を選んで払う時、この hook は条件が合えば止めない（網を名指しした問いの、前からの決まり）。
    if (verdict === "BLOCK") for (const reasons of [["l0_fail"], ["price_unverified"], ["operator_blacklist"]]) {
      const swapped = (async (input: string | URL | Request, init?: RequestInit) => {
        const res = await fetch(input, init);
        const body = (await res.json()) as Body;
        for (const a of body.accepts) if (a.recommendation === "BLOCK") a.reason_codes = reasons;
        return Response.json(body);
      }) as typeof globalThis.fetch;
      for (const selectedRequirements of [undefined, offerOn(twin)]) {
        fresh();
        const again = await vet402BeforePaymentHook({ fetch: swapped, apiBase: "https://vet402.com/api/v1" })({ paymentRequired: { x402Version: 2, resource: { url: urlOf(path) }, accepts: [offerOn(twin)] }, selectedRequirements } as never);
        assert.equal(again?.abort, true, `${path} ${reasons}: 止まる力は、理由の語で変わらない`);
      }
    }
  }
  for (const path of ["/other-blocked", "/blocked-unbought"]) {
    for (const over of [{}, { amount: "20001" }, { payTo: `0x${"9".repeat(40)}` }]) {
      for (const accepts of [[offerOn(CELO, over)], [offerOn(CELO, over), offerOn(BASE)]]) {
        fresh();
        const context = { paymentRequired: { x402Version: 2, resource: { url: urlOf(path) }, accepts }, selectedRequirements: accepts[0] };
        const said = await vet402BeforePaymentHook({ fetch, apiBase: "https://vet402.com/api/v1" })(context as never);
        assert.equal(said?.abort, true, `${path} ${JSON.stringify(over)} ${accepts.length}`);
      }
    }
    fresh();
    const fine = [offerOn(CELO), offerOn(BASE)];
    assert.equal(await vet402BeforePaymentHook({ fetch, apiBase: "https://vet402.com/api/v1" })({ paymentRequired: { x402Version: 2, resource: { url: urlOf(path) }, accepts: fine }, selectedRequirements: fine[1] } as never), undefined, "選んだ offer が Base の物なら止めない");
    // MCP は、送った網の掲載の判定で答える。
    fresh();
    const m = checkSellerOutput.parse(await checkSeller(mcpDeps(), { url: urlOf(path), network: CELO })) as unknown as Body;
    assert.equal(m.recommendation, "BLOCK");
    assert.match(JSON.stringify(m.next_action), /Do not pay|abort/);
    assert.doesNotMatch(JSON.stringify(m.next_action), /Pay only/);
  }
});

test("SDK の vet402BeforePay（refuse）: 掲載の無い網を名指しした支払いは、クエリの有無に関わらず止まる", { skip }, async () => {
  const resolveRoute = await import("@/app/api/v1/resolve/route");
  const decisionRoute = await import("@/app/api/v1/resources/[resourceId]/decision/route");
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const req = new NextRequest(url, { headers: { ...(init?.headers as Record<string, string>), ...ip() } });
    if (url.pathname === "/api/v1/resolve") return resolveRoute.GET(req);
    const resourceId = url.pathname.split("/")[4]!;
    return decisionRoute.GET(req, { params: Promise.resolve({ resourceId }) } as never);
  }) as typeof globalThis.fetch;
  for (const path of ["/only-base", "/only-base?chain=x&address=y", "/pair?chain=x"]) {
    fresh();
    const pay = (network: string, method = "GET") => vet402BeforePay({ network, method, onLookupError: "refuse", fetch, apiBase: "https://vet402.com/api/v1" })({ resource: urlOf(path) });
    await assert.rejects(pay("eip155:42161"), { reasonCode: "network_unmatched" }, path);
    await pay(CELO);
  }
  const { GET } = resolveRoute;
  const ask = async (path: string, extra: string) => (await (await GET(new NextRequest(`https://vet402.com/api/v1/resolve?q=${encodeURIComponent(urlOf(path))}${extra}`, { headers: ip() }))).json()) as { resource?: { resource_id: string; observatory_id: string }; network_unmatched?: true; not_found?: unknown };
  assert.equal((await ask("/pair", "&method=GET&network=celo")).resource!.observatory_id, id(11), "掲載のある網は、その網の掲載");
  const elsewhere = await ask("/pair", "&method=GET&network=arbitrum");
  assert.deepEqual([elsewhere.resource!.resource_id, elsewhere.network_unmatched], [resourceId("GET", urlOf("/pair")), true]);
  for (const extra of ["&method=GET&network=celo", "&method=GET", ""]) assert.equal("network_unmatched" in (await ask("/pair", extra)), false, extra);
  const none = await ask("/nothing-here", "&method=GET&network=arbitrum");
  assert.deepEqual([none.resource, none.network_unmatched], [undefined, undefined]);
});

test("find: 判定の隣と最後の配達に、その記録の網が出る。網の決まりは pay_network の時だけ、その網で効く", { skip }, async () => {
  const { checkFindRows } = await import("@/lib/find/find-checks");
  const { readListingDetails } = await import("@/lib/find/declared-schema-read");
  const row = (n: number, path: string) => ({ observatoryId: id(n), url: urlOf(path), method: "GET", network: CELO });
  const rows = [row(2, "/only-base"), row(5, "/own")];
  fresh();
  const all = [checkFindRows(rows), checkFindRows(rows, CELO), checkFindRows(rows, BASE), mcpDeps().checkFindRows!(rows, CELO)];
  const [plain, celo, base, mcp] = await Promise.all(all);
  const said = (m: typeof plain) => [m!.get(id(2))!.recommendation, m!.get(id(5))!.recommendation];
  assert.deepEqual([said(plain), said(celo), said(base), said(mcp)], [["ALLOW", "ALLOW"], ["WARN", "ALLOW"], [null, null], ["WARN", "ALLOW"]], "同時に読んでも、網の違う答えを分け合わない");
  assert.deepEqual([plain!.get(id(2))!.newest_delivery_network, plain!.get(id(5))!.newest_delivery_network], [BASE, CELO]);
  const details = await readListingDetails(db(), [id(1), id(2), id(5)], 30);
  assert.deepEqual([1, 2, 5].map((n) => details.get(id(n))!.lastDeliveredNetwork), [BASE, BASE, CELO]);
});
