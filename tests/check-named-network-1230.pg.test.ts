// 網か出品の id を指定した確認は、別の網の購入の日付・宛先・資産・値段を「合うべき条件」として返さない（2026-12-30）。
// 1 つの 402 が 2 つの網を出し、片方の掲載の行に、もう片方の網の購入が付いている場面。TEST_DATABASE_URL 必須。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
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
async function listing(n: number, path: string, net: Net, probe: "pass" | "fail" = "pass", offers: Net[] = [net]) {
  const url = urlOf(path);
  const t = NET[net];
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
async function delivered(n: number, net: Net, daysAgo: number) {
  const t = NET[net];
  const tx = `0x${(++seq).toString(16).padStart(64, "3")}`;
  await db().execute(sql`
    INSERT INTO x402_l1_purchases (endpoint_id, status, network, asset, pay_to, tx_hash, http_status_paid, payload_non_empty, settlement_verified, attempted_at, spent_units, amount_units, auth_nonce)
    VALUES (${id(n)}::uuid, 'settled', ${net}, ${t.asset}, ${t.payTo}, ${tx}, 200, true, true, now() - ${daysAgo}::int * interval '1 day', ${t.amount}, ${t.amount}, ${tx})`);
}

type Terms = { network: string; pay_to: string; asset: string; amount: string; verified_at: string };
type Body = Record<string, unknown> & {
  recommendation: string | null; reason_codes: string[]; verified_terms: Terms | null; record_url: string | null;
  evidence_age: { last_delivered_at: string; text: string } | null;
  other_network_delivery?: { network: string; network_name: string; delivered_at: string; record_url: string; note: string };
  listed_terms?: { network: string; pay_to: string };
  summary: { do: string; answer: string; next: string; record: { last_price: string | null; last_paid_to: string | null; last_delivered_at: string | null } };
  next_action: string; l1_purchases: { network: string }[];
  accepts: { terms_match: boolean; reason_codes: string[] }[]; listing_recommendation: string | null;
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
async function presign(path: string, nets: Net[], network?: string, amounts: Partial<Record<Net, string>> = {}): Promise<Body> {
  fresh();
  const accepts = nets.map((n) => ({ scheme: "exact", network: n, asset: NET[n].asset, amount: amounts[n] ?? NET[n].amount, payTo: NET[n].payTo }));
  const res = await handlePresign(
    new Request("https://vet402.com/api/v1/check/presign", { method: "POST", headers: { "Content-Type": "application/json", ...ip() }, body: JSON.stringify({ challenge: { x402Version: 2, accepts }, url: urlOf(path), method: "GET", ...(network ? { network } : {}) }) }),
    mcpDeps(),
  );
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.json()) as Body;
}
async function decision(path: string, network?: string): Promise<Body> {
  fresh();
  const { GET } = await import("@/app/api/v1/resources/[resourceId]/decision/route");
  const rid = resourceId("GET", urlOf(path))!;
  const res = await GET(new NextRequest(`https://vet402.com/api/v1/resources/${rid}/decision?role=payer${network ? `&network=${encodeURIComponent(network)}` : ""}`, { headers: ip() }), { params: Promise.resolve({ resourceId: rid }) } as never);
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
    for (const b of [await check(path, `&network=${net}`), await decision(path, net)]) assert.deepEqual([b.recommendation, b.reason_codes], [direct.recommendation, direct.reason_codes], path);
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
  assert.match(plain, /Last delivery: .+ UTC\n/);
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

test("旗を入れた時だけ、配達の無い網の ALLOW が WARN になる。全部の口で同じ", { skip }, async () => {
  const saved = process.env.VET402_NAMED_NETWORK_CAP;
  try {
    for (const [flag, want] of [[undefined, "ALLOW"], ["on", "WARN"]] as const) {
      if (flag) process.env.VET402_NAMED_NETWORK_CAP = flag;
      else delete process.env.VET402_NAMED_NETWORK_CAP;
      const c = await check("/only-base", "&network=celo");
      const d = await decision("/only-base", "celo");
      assert.deepEqual([c.recommendation, d.recommendation], [want, want]);
      assert.deepEqual([c.reason_codes.includes("network_not_delivered"), d.reason_codes.includes("network_not_delivered")], [flag === "on", flag === "on"]);
      assert.equal(c.summary.do, "ask_user");
      if (flag) assert.deepEqual([c.listing_recommendation, d.listing_recommendation], ["ALLOW", "ALLOW"]);
      assert.equal((await check("/both", "&network=celo")).recommendation, "ALLOW");
      assert.equal((await check("/only-base")).recommendation, "ALLOW");
      fresh();
      checkSellerOutput.parse(await checkSeller(mcpDeps(), { url: urlOf("/only-base"), network: CELO }));
    }
  } finally {
    if (saved === undefined) delete process.env.VET402_NAMED_NETWORK_CAP;
    else process.env.VET402_NAMED_NETWORK_CAP = saved;
  }
});

test("find: 判定の隣と最後の配達に、その記録の網が出る", { skip }, async () => {
  const { checkFindRows } = await import("@/lib/find/find-checks");
  const { readListingDetails } = await import("@/lib/find/declared-schema-read");
  fresh();
  const row = (n: number, path: string) => ({ observatoryId: id(n), url: urlOf(path), method: "GET", network: CELO });
  const checks = await checkFindRows([row(2, "/only-base"), row(5, "/own")]);
  assert.deepEqual([checks.get(id(2))!.recommendation, checks.get(id(2))!.newest_delivery_network], ["ALLOW", BASE]);
  assert.equal(checks.get(id(5))!.newest_delivery_network, CELO);
  process.env.VET402_NAMED_NETWORK_CAP = "on";
  try {
    fresh();
    assert.equal((await checkFindRows([row(2, "/only-base")])).get(id(2))!.recommendation, "WARN");
  } finally {
    delete process.env.VET402_NAMED_NETWORK_CAP;
  }
  const details = await readListingDetails(db(), [id(1), id(2), id(5)], 30);
  assert.deepEqual([1, 2, 5].map((n) => details.get(id(n))!.lastDeliveredNetwork), [BASE, BASE, CELO]);
});
