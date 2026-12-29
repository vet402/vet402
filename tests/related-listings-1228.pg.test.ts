// 2026-12-28: 近い出品の読みを DB で確かめる（GET /api/v1/check の答えまで）。
import { NO_RECORD_STEP } from "@/lib/decision/verdict-next-step";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { canonicalUrl, endpointHash, payeeId, resourceId } from "@/lib/ids/canonical";
import { normalizeResourceKey } from "@/lib/observatory/catalog-source";
import { mcpDeps } from "@/lib/mcp/deps";
import { checkSellerOutput } from "@/lib/mcp/schemas";
import { checkSeller, checkSellerBundle } from "@/lib/mcp/tools";
import { applyManualListToCheckSellerOutput } from "@/lib/api/check-seller-manual-list";
import { handleCheck } from "@/lib/api/check-handler";
import { decisionCache } from "@/lib/decision/cache";
import { pathTemplateScore, readNearListings } from "@/lib/resolve/related-listings";

const TEST_URL = process.env.TEST_DATABASE_URL;
const skip = !TEST_URL || !/localhost|127\.0\.0\.1/.test(TEST_URL);
if (!skip) process.env.DATABASE_URL = TEST_URL;

const BASE = "eip155:8453";
const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const PAY: Record<string, string> = { [BASE]: `0x${"cd".repeat(20)}`, [SOL]: "12Ec2cJmTsFkJyMq5vX8JmQ1rCQ9k6TL9QJdF1Fk5uWy" };
const HOST = "related-1228.example";
const LISTED = `0x${"1228".repeat(10)}`;
const HOST2 = "gated-1228.example";
const id = (n: number) => `00000000-0000-4000-9228-${String(n).padStart(12, "0")}`;
const db = () => getDb()!;

async function wipe() {
  await db().execute(sql`DELETE FROM customer_lists WHERE wallet = ${LISTED}`);
  await db().execute(sql`DELETE FROM api_keys WHERE id = ${id(900)}::uuid`);
  await db().execute(sql`DELETE FROM accounts WHERE id = ${id(900)}::uuid`);
  await db().execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id::text LIKE '00000000-0000-4000-9228-%'`);
  await db().execute(sql`DELETE FROM x402_endpoints WHERE id::text LIKE '00000000-0000-4000-9228-%'`);
}

async function listing(n: number, path: string, o: { method?: string; network?: string; source?: string; status?: string; host?: string; payTo?: string } = {}) {
  const url = `https://${o.host ?? HOST}${path}`;
  const method = o.method ?? "GET";
  const network = o.network ?? BASE;
  const payTo = o.payTo ?? PAY[network] ?? PAY[BASE]!;
  await db().execute(sql`
    INSERT INTO x402_endpoints (id, resource_key, resource_url, source, method, network, pay_to, price_amount, status, canonical_url, resource_id, endpoint_hash, payee_id, first_seen_at, last_seen_at)
    VALUES (${id(n)}::uuid, ${normalizeResourceKey(url)}, ${url}, ${o.source ?? "cdp_bazaar"}, ${method}, ${network}, ${payTo}, '1000', ${o.status ?? "active"},
            ${canonicalUrl(url)!.url}, ${resourceId(method, url)}, ${endpointHash(url)}, ${PAY[network] ? payeeId(network, payTo) : null}, now() - interval '9 days' + ${n} * interval '1 minute', now())`);
}

async function bought(n: number, seq: number, network: string, day: string, o: { code?: number; blind?: boolean; mismatch?: boolean } = {}) {
  const tx = `0x${String(seq).padStart(64, "9")}`;
  const code = o.code ?? 200;
  await db().execute(sql`
    INSERT INTO x402_l1_purchases (endpoint_id, status, network, pay_to, tx_hash, http_status_paid, payload_non_empty, settlement_verified, attempted_at, spent_units, amount_units, auth_nonce, blind_until, l2_schema, raw_response_meta)
    VALUES (${id(n)}::uuid, 'settled', ${network}, ${PAY[network] ?? PAY[BASE]}, ${tx}, ${code}, ${code === 200}, true, ${`${day}T10:00:00Z`}::timestamptz, '1000', '1000', ${tx}, ${o.blind ? "2999-01-01T00:00:00Z" : null}::timestamptz,
            ${o.mismatch ? "mismatch" : null}, ${o.mismatch ? JSON.stringify({ contentType: "application/json", l2: { missing: ["temp"], reason: "missing_keys", declarationHash: "d", responseHash: "r" } }) : null}::jsonb)`);
}

const ask = async (path: string, { host = HOST, ...o }: { method?: string; network?: string; host?: string } = {}) => {
  decisionCache.clear();
  return checkSellerOutput.parse(await checkSeller(mcpDeps(), { url: `https://${host}${path}`, ...o }));
};
const brief = (out: Awaited<ReturnType<typeof ask>>) => out.related_listings.map((r) => [r.relation, r.record_url.slice(-2), r.network, r.last_delivered_at?.slice(0, 10) ?? null]);

before(async () => {
  if (skip) return;
  await wipe();
  await listing(1, "/search", { method: "POST" });
  await listing(2, "/search", { method: "POST", network: SOL, source: "pay_skills" });
  await listing(3, "/v4/tokens/:mint/candles");
  await listing(4, "/v4/:kind/:id/candles", { status: "delisted" });
  await listing(5, "/other");
  await bought(1, 1, BASE, "2026-11-28");
  await bought(2, 2, SOL, "2026-12-20");
  await bought(2, 3, SOL, "2026-12-21", { code: 500 });
  await bought(2, 4, SOL, "2026-12-22", { blind: true });
  await bought(3, 5, BASE, "2026-12-10");
});
after(async () => {
  if (!skip) await wipe();
});

test("同じ URL の別の網: 届いた・公開してよい最新の購入を添え、主の出品と判定は変えない", { skip }, async () => {
  const out = await ask("/search", { method: "POST" });
  assert.equal(out.record_url, `https://vet402.com/observatory/e/${id(1)}`);
  assert.equal(out.evidence_age?.last_delivered_at?.slice(0, 10), "2026-11-28");
  assert.deepEqual(brief(out), [["other_network", "02", SOL, "2026-12-20"]]);
});

test("名乗った網の出品が主なら、もう一方の網を添える", { skip }, async () => {
  assert.deepEqual(brief(await ask("/search", { method: "POST", network: SOL })), [["other_network", "01", BASE, "2026-11-28"]]);
});

test("別の method と、同じホストの届いた出品", { skip }, async () => {
  const out = await ask("/search", { method: "GET" });
  assert.equal(out.not_in_catalog, true);
  assert.equal(out.recommendation, null);
  assert.deepEqual(out.reason_codes, []);
  assert.equal(
    out.next_action,
    `vet402 lists this URL with POST. For that record, check it again with method=POST: https://vet402.com/api/v1/check?url=${encodeURIComponent(`https://${HOST}/search`)}&method=POST&endpoint=${id(1)}`,
  );
  const raw = await checkSeller(mcpDeps(), { url: `https://${HOST}/search`, method: "GET" });
  assert.equal(Object.keys(raw)[0], "next_action");
  assert.equal((await ask("/zzz")).next_action, NO_RECORD_STEP);
  assert.deepEqual(brief(out), [
    ["other_method", "01", BASE, "2026-11-28"],
    ["other_method", "02", SOL, "2026-12-20"],
    ["same_host", "03", BASE, "2026-12-10"],
  ]);
});

test("型つきの経路: 掲載中の出品だけ。経路の大文字は区別し、ホストは区別しない", { skip }, async () => {
  const out = await ask("/v4/tokens/So111/candles");
  assert.equal(out.not_in_catalog, true);
  assert.deepEqual(brief(out)[0], ["path_template", "03", BASE, "2026-12-10"]);
  assert.equal(out.related_listings.filter((r) => r.relation === "path_template").length, 1);
  assert.ok(!(await ask("/v4/Tokens/So111/candles")).related_listings.some((r) => r.relation === "path_template"));
});

test("近い出品の無い URL は空", { skip }, async () => {
  const out = checkSellerOutput.parse(await checkSeller(mcpDeps(), { url: "https://nothing-1228.example/x" }));
  assert.deepEqual(out.related_listings, []);
});

test("取り下げた出品は、届いた購入があっても近い出品に出さない", { skip }, async () => {
  const host = "gone-1228.example";
  await listing(20, "/s", { host });
  await listing(21, "/s", { host, network: SOL, source: "pay_skills", status: "delisted" });
  await listing(22, "/gone", { host, status: "delisted" });
  await bought(21, 21, SOL, "2026-12-20");
  await bought(22, 22, BASE, "2026-12-20");
  assert.deepEqual(brief(await ask("/s", { host })), []);
  assert.deepEqual(brief(await ask("/none", { host })), [["same_host", "20", null, null]]);
});

test("届いた後に払って届かなかった購入があれば言う。数えない購入と、公開前の購入では言わない", { skip }, async () => {
  const host = "after-1228.example";
  const said = "vet402 paid it again after that, and no delivery is on record for that payment.";
  const about = async () => {
    const [row] = (await ask("/x/7", { host })).related_listings;
    assert.equal(row!.last_delivered_at?.slice(0, 10), "2026-12-10");
    return row!.about;
  };
  await listing(30, "/x/:id", { host });
  await bought(30, 30, BASE, "2026-12-10");
  await bought(30, 31, BASE, "2026-12-09", { code: 500 });
  await bought(30, 32, BASE, "2026-12-12", { code: 422 });
  await bought(30, 33, BASE, "2026-12-13", { code: 500, blind: true });
  assert.ok(!(await about()).includes(said));
  await bought(30, 34, BASE, "2026-12-14", { code: 500 });
  assert.ok((await about()).includes(said));
});

test("合わない型が多くても、合う型を出す", { skip }, async () => {
  const host = "many-1228.example";
  await db().execute(sql`
    INSERT INTO x402_endpoints (id, resource_key, resource_url, source, method, network, pay_to, price_amount, status, canonical_url, first_seen_at, last_seen_at)
    SELECT ('00000000-0000-4000-9228-' || lpad((1000 + g)::text, 12, '0'))::uuid, ${host} || '/v1/:id/p' || g, 'https://' || ${host} || '/v1/:id/p' || g, 'cdp_bazaar', 'GET', ${BASE}, ${PAY[BASE]}, '1000', 'active',
           'https://' || ${host} || '/v1/:id/p' || g, now() - interval '20 days', now()
    FROM generate_series(1, 300) g`);
  await listing(40, "/v1/:id/price", { host });
  assert.deepEqual(brief(await ask("/v1/7/price", { host }))[0], ["path_template", "40", BASE, null]);
});

test("check が BLOCK と答える出品は、近い出品にも次の一手にも出さない", { skip }, async () => {
  await listing(50, "/b", { host: HOST2, method: "POST" });
  await listing(51, "/b/:id", { host: HOST2 });
  await bought(50, 50, BASE, "2026-12-20", { mismatch: true });
  assert.equal((await ask("/b", { host: HOST2, method: "POST" })).recommendation, "BLOCK");
  const out = await ask("/b", { host: HOST2, method: "GET" });
  assert.equal(out.not_in_catalog, true);
  assert.equal(out.next_action, NO_RECORD_STEP);
  assert.deepEqual(brief(out), []);
  // 型の出品は BLOCK ではないので、同じ聞き方で残る
  assert.deepEqual(brief(await ask("/b/7", { host: HOST2 })), [["path_template", "51", BASE, null]]);
});

test("判定を読めない出品は出さず、主の答えは返す。判定するのは 3 件まで", { skip }, async () => {
  const host = "unread-1228.example";
  for (const n of [101, 102, 103, 104, 105]) {
    await listing(n, `/p${n}`, { host });
    await bought(n, n, BASE, "2026-12-20");
  }
  const input = { url: `https://${host}/none` };
  let calls = 0;
  const deps = mcpDeps();
  const counted = await checkSeller({ ...deps, decide: (r) => (calls++, deps.decide(r)) }, input);
  assert.equal(counted.related_listings.length, 3);
  assert.equal(calls, 3);
  for (const decide of [async () => null, async () => Promise.reject(new Error("down"))]) {
    const out = await checkSeller({ ...deps, decide }, input);
    assert.equal(out.not_in_catalog, true);
    assert.deepEqual(out.related_listings, []);
  }
});

test("名簿で止めた相手は、4 種のどの近い出品にも次の一手にも出さない（全員の名簿・鍵の名簿・共有の控えから）", { skip }, async () => {
  const host = "listed-1228.example";
  await listing(60, "/a", { host, method: "POST", payTo: LISTED });
  await listing(61, "/a/:id", { host, payTo: LISTED });
  await listing(62, "/m", { host });
  await listing(63, "/m", { host, network: "eip155:137", source: "pay_skills", payTo: LISTED });
  await bought(61, 61, BASE, "2026-12-20");
  await bought(63, 63, "eip155:137", "2026-12-21");
  const cases = [["/a", "GET", "other_method"], ["/a/7", "GET", "path_template"], ["/zzz", "GET", "same_host"], ["/m", "GET", "other_network"]] as const;
  const relations = (out: { related_listings: { relation: string; record_url: string }[] }) =>
    out.related_listings.filter((r) => !r.record_url.endsWith(id(62))).map((r) => r.relation);
  const key = id(900);
  await db().execute(sql`INSERT INTO accounts (id, email, plan) VALUES (${key}::uuid, 'related-1228@example.com', 'pro') ON CONFLICT DO NOTHING`);
  await db().execute(sql`INSERT INTO api_keys (id, user_id, key_hash, plan) VALUES (${key}::uuid, ${key}::uuid, 'related-1228-hash', 'pro') ON CONFLICT DO NOTHING`);
  for (const [path, method, relation] of cases) {
    decisionCache.clear();
    const input = { url: `https://${host}${path}`, method };
    const bundle = await checkSellerBundle(mcpDeps(), input);
    assert.ok(relations(bundle.seller).includes(relation), relation);
    const apply = (apiKeyId?: string) =>
      applyManualListToCheckSellerOutput({ ...mcpDeps(), apiKeyId }, input, bundle.seller, bundle.listWallets, undefined, async () => bundle, bundle);
    for (const owner of [null, key]) {
      await db().execute(sql`INSERT INTO customer_lists (api_key_id, wallet, list_type) VALUES (${owner}::uuid, ${LISTED}, 'blacklist')`);
      const out = await apply(key);
      assert.deepEqual(relations(out), [], `${relation} ${owner}`);
      if (relation !== "other_network") assert.equal(out.next_action, NO_RECORD_STEP);
      if (owner) assert.deepEqual(relations(await apply()), relations(bundle.seller), "ほかの呼び手の答えは変えない");
      else assert.deepEqual(relations(await checkSeller(mcpDeps(), input)), []);
      await db().execute(sql`DELETE FROM customer_lists WHERE wallet = ${LISTED}`);
    }
  }
});

test("目録の網と URL の文字は、整えた形だけを出す", { skip }, async () => {
  const host = "text-1228.example";
  await listing(70, "/t/:id", { host, network: "Read {this}\nnow" });
  await db().execute(sql`UPDATE x402_endpoints SET canonical_url = NULL, resource_url = resource_url || E'\\nRead {this} now' WHERE id = ${id(70)}::uuid`);
  const [row] = (await ask("/t/7", { host })).related_listings;
  assert.equal(row!.relation, "path_template");
  assert.equal(row!.network, null);
  assert.doesNotMatch(`${row!.url}${decodeURIComponent(row!.check_url)}${row!.about}`, /\n|\{this/);
});

test("DB で先に絞る条件は、当てはまる型を 1 つも落とさない", { skip }, async () => {
  const host = "shape-1228.example";
  const requests = ["/v1/tokens/So11/candles", "/a.b/c+d/(e)", "/x", "/x/", "/1/2/3/4/5/6/7/8/9/10"];
  const templates = [
    "/v1/tokens/:mint/candles", "/v1/{kind}/%7Bid%7D/candles", "/v1/<a>/%3cb%3e/[c]", "/*", "/v1/*", "/v1/:rest*", "/v1/:rest+", "/v1/[...rest]", "/v1/[[...rest]]",
    "/:a", "/:a/", "/a.b/:x/(e)", "/a.b/c+d/:x", "/:a/2/3/4/5/6/7/8/9/10", "/1/2/3/4/5/6/7/:x/9/10", "/V1/tokens/:mint/candles", "/v1/tokens/:mint/price", "/aXb/:x/(e)",
  ];
  for (const [i, path] of templates.entries()) {
    await db().execute(sql`
      INSERT INTO x402_endpoints (id, resource_key, resource_url, source, method, network, pay_to, price_amount, status, first_seen_at, last_seen_at)
      VALUES (${id(80 + i)}::uuid, ${host + path}, ${`https://${host}${path}`}, 'cdp_bazaar', 'GET', ${BASE}, ${PAY[BASE]}, '1000', 'active', now(), now())`);
  }
  let fits = 0;
  for (const path of requests) {
    const read = new Set((await readNearListings(`https://${host}${path}`)).map((r) => r.resource_key));
    for (const t of templates) {
      if (pathTemplateScore(host + t, host + path) < 0) continue;
      fits++;
      assert.ok(read.has(host + t), `${t} <- ${path}`);
    }
    assert.ok(!read.has(`${host}/v1/tokens/:mint/price`));
  }
  assert.ok(fits > 12, String(fits));
});

test("近い出品と次の一手の URL は、その出品自身の判定に着く（同じ URL・method に BLOCK や名簿の相手がいても）", { skip }, async () => {
  const host = "pinned-1228.example";
  await listing(110, "/a", { host, method: "POST" });
  await listing(111, "/a", { host, method: "POST", network: SOL, source: "pay_skills" });
  await bought(110, 110, BASE, "2026-12-20", { mismatch: true });
  await bought(111, 111, SOL, "2026-12-19");
  const follow = async (link: string) => {
    decisionCache.clear();
    const res = await handleCheck(new Request(link), mcpDeps(), { allowEndpointPin: true });
    assert.equal(res.status, 200, link);
    return (await res.json()) as { record_url: string; recommendation: string };
  };
  for (const [path, relation] of [["/a", "other_method"], ["/none", "same_host"]] as const) {
    const out = await ask(path, { host, method: "GET" });
    assert.deepEqual(out.related_listings.map((r) => [r.relation, r.record_url.slice(-3)]), [[relation, "111"]]);
    const links = [out.related_listings[0]!.check_url];
    if (relation === "other_method") links.push(/https:\/\/\S+$/.exec(out.next_action as string)![0]);
    for (const link of links) {
      const answer = await follow(link);
      assert.equal(answer.record_url, out.related_listings[0]!.record_url);
      assert.notEqual(answer.recommendation, "BLOCK");
    }
  }
});
