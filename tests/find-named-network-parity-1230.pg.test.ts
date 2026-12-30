// 払う網を名指しした find の判定と、同じ URL・同じ網の check を、掲載の組ごとに並べる（TEST_DATABASE_URL 必須）。
// 決まり: find は check?network= より弱くならない。null と ALLOW は必ず check と同じ。行の掲載が BLOCK なら載せない。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const skip = !TEST_DB;
if (TEST_DB) {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
}
process.env.PROXY_HEADER_SOURCE = "generic";

const BASE = "eip155:8453";
const CELO = "eip155:42220";
const PAY = { [BASE]: { asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: `0x${"b".repeat(40)}` }, [CELO]: { asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C", payTo: `0x${"c".repeat(40)}` } } as const;
type Net = keyof typeof PAY;
type Verdict = "ALLOW" | "WARN" | "BLOCK" | null;
/** 掲載 1 つ。bought は、その掲載に付いた購入（網と何日前か）。 */
type Listing = { net: Net; bought: [Net, number][]; probe?: "pass" | "fail"; missingKey?: boolean };

/** 組ごとの、行（1 つ目の掲載）の find の判定と、check?network=celo の判定。find の "left out" は載らない事。 */
const CASES: { name: string; listings: Listing[]; find: Verdict | "left out"; check: Verdict }[] = [
  { name: "same-allow", listings: [{ net: CELO, bought: [[CELO, 1]] }], find: "ALLOW", check: "ALLOW" },
  { name: "same-warn", listings: [{ net: CELO, bought: [[BASE, 1]] }], find: "WARN", check: "WARN" },
  { name: "same-block", listings: [{ net: CELO, bought: [[CELO, 1]], probe: "fail" }], find: "left out", check: "BLOCK" },
  // 掲載は Base だけ。Celo で届いた購入の有無に関わらず、Celo の判定は無い。
  { name: "other-only-bought", listings: [{ net: BASE, bought: [[CELO, 9], [BASE, 1]] }], find: null, check: null },
  { name: "other-only-unbought", listings: [{ net: BASE, bought: [[BASE, 1]] }], find: null, check: null },
  { name: "other-only-warn", listings: [{ net: BASE, bought: [[BASE, 1]], missingKey: true }], find: null, check: null },
  { name: "other-only-block", listings: [{ net: BASE, bought: [[BASE, 1]], probe: "fail" }], find: "left out", check: null },
  { name: "both-allow", listings: [{ net: BASE, bought: [[BASE, 1], [CELO, 2]] }, { net: CELO, bought: [[CELO, 1]] }], find: "ALLOW", check: "ALLOW" },
  { name: "both-warn", listings: [{ net: BASE, bought: [[BASE, 1]], missingKey: true }, { net: CELO, bought: [[CELO, 1]], missingKey: true }], find: "WARN", check: "WARN" },
  { name: "allow-warn", listings: [{ net: BASE, bought: [[BASE, 1], [CELO, 2]] }, { net: CELO, bought: [[CELO, 1]], missingKey: true }], find: "WARN", check: "WARN" },
  { name: "allow-block", listings: [{ net: BASE, bought: [[BASE, 1], [CELO, 2]] }, { net: CELO, bought: [[CELO, 1]], probe: "fail" }], find: "left out", check: "BLOCK" },
  { name: "block-allow", listings: [{ net: BASE, bought: [[BASE, 1]], probe: "fail" }, { net: CELO, bought: [[CELO, 1]] }], find: "left out", check: "ALLOW" },
  // check が ALLOW でも、行の掲載の WARN は残る。
  { name: "warn-allow", listings: [{ net: BASE, bought: [[BASE, 1], [CELO, 2]], missingKey: true }, { net: CELO, bought: [[CELO, 1]] }], find: "WARN", check: "ALLOW" },
  // どちらの掲載も自分の網で届いている。行の掲載の判定に、払う網の上限を掛けない。
  { name: "each-own-allow", listings: [{ net: BASE, bought: [[BASE, 1]] }, { net: CELO, bought: [[CELO, 1]] }], find: "ALLOW", check: "ALLOW" },
];
const RANK = { ALLOW: 0, WARN: 1, BLOCK: 2 };
const idOf = (c: number, l: number) => `00000000-0000-4000-9341-${String(c * 10 + l).padStart(12, "0")}`;
const urlOf = (name: string) => `https://${name}.parity-1230.example/weather`;

const database = async () => (await import("@/lib/db/client")).getDb()!;
const wipe = async () => (await database()).execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, customer_lists RESTART IDENTITY CASCADE`);
async function fresh() {
  (await import("@/lib/decision/decide")).invalidateDecisionCache();
  (await import("@/lib/api/check-seller-cache")).__resetCheckSellerLatencyHelpersForTests();
}

let tx = 0;
/** 全部の行の時刻をここから数える。購入は 1 件ごとに 1 ミリ秒ずらす。機械の時計にも、DB が同点の行を返す順番にも左右されない。 */
const NOW = Date.now();
async function add(name: string, observatoryId: string, l: Listing, source: string) {
  const db = await database();
  const schema = await import("@/lib/db/schema");
  const { resourceId, payeeId } = await import("@/lib/ids/canonical");
  const url = urlOf(name);
  const offer = (n: Net) => ({ scheme: "exact", network: n, asset: PAY[n].asset, amount: "2000", payTo: PAY[n].payTo });
  const declared = { type: "object", properties: { input: { properties: { queryParams: { type: "object", properties: {} } } }, output: { properties: { example: { required: ["id"], properties: { id: {}, temp: {} } } } } } };
  await db.insert(schema.x402Endpoints).values({
    id: observatoryId, resourceKey: url.slice(8), resourceUrl: url, canonicalUrl: url, resourceId: resourceId("GET", url), source, network: l.net, method: "GET", payTo: PAY[l.net].payTo,
    payeeId: payeeId(l.net, PAY[l.net].payTo), description: "Weather forecast for a city.", priceAsset: PAY[l.net].asset, priceAmount: "2000", declaredSchema: declared, rawAccepts: [offer(BASE), offer(CELO)], status: "active",
  } as never);
  const ok = l.probe !== "fail";
  for (const h of [1, 3, 5]) {
    await db.insert(schema.x402L0Probes).values({ endpointId: observatoryId, probedAt: new Date(NOW - h * 3_600_000), verdict: ok ? "pass" : "fail", method: "GET", dialect: "x402v2", httpStatus: ok ? 402 : 500, has402Challenge: ok, acceptsValid: ok, priceConsistent: true, metadataConsistent: true } as never);
  }
  for (const [network, days] of l.bought) {
    const example = { exampleHash: "ab".repeat(32) };
    await db.insert(schema.x402L1Purchases).values({
      endpointId: observatoryId, attemptedAt: new Date(NOW + tx - days * 86_400_000), status: "settled", httpStatusPaid: 200, payloadNonEmpty: true, settlementVerified: true,
      txHash: `0x${(++tx).toString(16).padStart(64, "0")}`, network, payTo: PAY[network].payTo, asset: PAY[network].asset, amountUnits: "2000", spentUnits: "2000",
      l2Schema: l.missingKey ? "mismatch" : "match",
      rawResponseMeta: { contentType: "application/json", l2: { missing: l.missingKey ? ["temp"] : [], reason: l.missingKey ? "missing_keys" : null, declarationHash: "ab".repeat(32), responseHash: "cd".repeat(32), liveOutputExample: example } },
    } as never);
    if (l.missingKey) {
      const live = JSON.stringify({ document: { extensions: { bazaar: { info: { output: { example: { id: "x", temp: "x" } } }, schema: declared } } } });
      await db.execute(sql`UPDATE x402_l1_purchases SET challenge_402 = ${live}::jsonb WHERE endpoint_id = ${observatoryId}::uuid`);
    }
  }
}

const checkOf = async (name: string) => {
  await fresh();
  const { handleCheck } = await import("@/lib/api/check-handler");
  const { mcpDeps } = await import("@/lib/mcp/deps");
  const res = await handleCheck(new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent(urlOf(name))}&method=GET&network=${CELO}`), mcpDeps(), { completeUrl: true });
  assert.equal(res.status, 200);
  return (await res.json()) as { recommendation: Verdict; reason_codes: string[]; network_unmatched?: boolean };
};

type Row = { url: string; check: { recommendation: Verdict; reason_codes: string[] } };
type Answer = { rows: Row[]; not_shown: { allow: number; warn: number; no_verdict: number } };
const QUERY = "q=weather&pay_network=celo&pay_asset=USDC";
/** 払う網を受ける 3 つの口。 */
const MOUTHS: Record<string, () => Promise<Answer>> = {
  "GET /api/v1/find": async () => {
    const { handleFind } = await import("@/lib/find/find-handler");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const res = await handleFind(new Request(`https://vet402.com/api/v1/find?${QUERY}&limit=10`), { db: await database(), findAlternatives: mcpDeps().findAlternatives! } as never, { allowLimit: true, completeUrl: true, shortRule: true });
    const body = (await res.json()) as { alternatives: Row[]; checked_not_shown: Answer["not_shown"] };
    return { rows: body.alternatives, not_shown: body.checked_not_shown };
  },
  "GET /api/v1/paid/find": async () => {
    const { handleFind } = await import("@/lib/find/find-handler");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const res = await handleFind(new Request(`https://vet402.com/api/v1/paid/find?${QUERY}`), { db: await database(), findAlternatives: mcpDeps().findAlternatives! } as never);
    const body = (await res.json()) as { alternatives: Row[]; checked_not_shown: Answer["not_shown"] };
    return { rows: body.alternatives, not_shown: body.checked_not_shown };
  },
  find_x402_sellers: async () => {
    const { findSellers } = await import("@/lib/mcp/tools");
    const { mcpDeps } = await import("@/lib/mcp/deps");
    const out = await findSellers(mcpDeps(), { query: "weather", limit: 3, pay_network: "celo", pay_asset: "USDC" } as never);
    assert.ok(typeof out === "object" && "sellers" in out, JSON.stringify(out));
    return { rows: out.sellers as unknown as Row[], not_shown: out.checked_not_shown! };
  },
};

before(async () => {
  if (skip) return;
  await wipe();
  for (const [c, { name, listings }] of CASES.entries()) for (const [l, one] of listings.entries()) await add(name, idOf(c, l), one, `src${l}`);
});
after(async () => {
  if (!skip) await wipe();
});

test("each pair of listings: find is never weaker than check on the pay network, and null and ALLOW are the same in both", { skip }, async () => {
  const { checkFindRows } = await import("@/lib/find/find-checks");
  await fresh();
  const got = await checkFindRows(CASES.map(({ name, listings }, c) => ({ observatoryId: idOf(c, 0), url: urlOf(name), method: "GET", network: listings[0]!.net })), CELO);
  for (const [c, want] of CASES.entries()) {
    const row = got.get(idOf(c, 0))!;
    const answer = await checkOf(want.name);
    assert.equal(answer.recommendation, want.check, `check ${want.name}`);
    assert.equal(row.recommendation, want.find === "left out" ? "BLOCK" : want.find, `find ${want.name}`);
    if (row.recommendation === null || row.recommendation === "ALLOW") assert.deepEqual([row.recommendation, row.reason_codes], [answer.recommendation, answer.reason_codes], want.name);
    if (answer.recommendation !== null) assert.ok(RANK[row.recommendation!] >= RANK[answer.recommendation], want.name);
    else assert.ok(row.recommendation === null || row.recommendation === "BLOCK", want.name);
    if (want.check === null) assert.equal(answer.network_unmatched, true, want.name);
  }
  const nothing = await checkFindRows([{ observatoryId: idOf(99, 0), url: urlOf("nothing-listed"), method: "GET", network: BASE }], CELO);
  assert.equal(nothing.get(idOf(99, 0))!.recommendation, null);
  assert.equal((await checkOf("nothing-listed")).recommendation, null);
});

for (const [mouth, ask] of Object.entries(MOUTHS)) {
  test(`${mouth}: the rows hold those verdicts, ALLOW rows come first and BLOCK rows are absent`, { skip }, async () => {
    await fresh();
    const { rows, not_shown } = await ask();
    // MCP は答えの大きさの上限で行を減らす。
    assert.ok(rows.length >= (mouth === "find_x402_sellers" ? 1 : 3), String(rows.length));
    for (const row of rows) {
      const want = CASES.find((c) => urlOf(c.name) === row.url)!;
      assert.notEqual(want.name, "same-block");
      const answer = await checkOf(want.name);
      if (row.check.recommendation === null || row.check.recommendation === "ALLOW") assert.equal(row.check.recommendation, answer.recommendation, want.name);
      else assert.ok(answer.recommendation !== null && RANK[row.check.recommendation] >= RANK[answer.recommendation], want.name);
      assert.notEqual(row.check.recommendation, "BLOCK", want.name);
    }
    // その網で届いた行の中では、ALLOW が判定の無い行より先。
    const at = (name: string) => rows.findIndex((r) => r.url === urlOf(name));
    if (at("other-only-bought") >= 0) assert.ok(at("same-allow") >= 0 && at("same-allow") < at("other-only-bought"));
    if (mouth === "GET /api/v1/find") assert.ok(at("other-only-bought") >= 0, "the row with no verdict on the pay network is listed");
    assert.ok(not_shown.no_verdict + rows.filter((r) => r.check.recommendation === null).length >= 1);
    assert.equal(rows.filter((r) => r.check.recommendation === "ALLOW").length + not_shown.allow <= CASES.filter((c) => c.check === "ALLOW" && c.find !== "WARN").length, true, "ALLOW counts hold only listings that check answers ALLOW for on the pay network");
  });
}

test("presign on the pay network without a listing: says whether the past delivery went to the payTo of the offer, with no verdict", { skip }, async () => {
  const { handlePresign } = await import("@/lib/api/presign-handler");
  const { mcpDeps } = await import("@/lib/mcp/deps");
  const ask = async (name: string, payTo: string) => {
    await fresh();
    const accepts = [{ scheme: "exact", network: CELO, asset: PAY[CELO].asset, amount: "2000", payTo, maxTimeoutSeconds: 60 }];
    const body = { url: urlOf(name), method: "GET", network: "celo", challenge: { x402Version: 2, resource: { url: urlOf(name) }, accepts } };
    const res = await handlePresign(new Request("https://vet402.com/api/v1/check/presign", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), mcpDeps());
    return (await res.json()) as { summary: string; recommendation: Verdict };
  };
  const same = await ask("other-only-bought", PAY[CELO].payTo);
  assert.equal(same.recommendation, null);
  assert.match(same.summary, /^Ask your user before you pay this offer\. .*vet402 paid this URL on Celo on \d{4}-\d\d-\d\d for 0\.002 USDC and content came back, to the payTo in accepts\[0\]\. That is one past purchase and no verdict\./);
  assert.match((await ask("other-only-bought", PAY[BASE].payTo)).summary, /to a payTo that this offer does not name\. That is one past purchase/);
  assert.doesNotMatch((await ask("other-only-unbought", PAY[CELO].payTo)).summary, /past purchase/);
});
