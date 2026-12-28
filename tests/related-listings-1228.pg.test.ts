// 2026-12-28: 近い出品の読みを DB で確かめる（GET /api/v1/check の答えまで）。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { canonicalUrl, endpointHash, payeeId, resourceId } from "@/lib/ids/canonical";
import { normalizeResourceKey } from "@/lib/observatory/catalog-source";
import { mcpDeps } from "@/lib/mcp/deps";
import { checkSellerOutput } from "@/lib/mcp/schemas";
import { checkSeller } from "@/lib/mcp/tools";

const TEST_URL = process.env.TEST_DATABASE_URL;
const skip = !TEST_URL || !/localhost|127\.0\.0\.1/.test(TEST_URL);
if (!skip) process.env.DATABASE_URL = TEST_URL;

const BASE = "eip155:8453";
const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const PAY: Record<string, string> = { [BASE]: `0x${"cd".repeat(20)}`, [SOL]: "12Ec2cJmTsFkJyMq5vX8JmQ1rCQ9k6TL9QJdF1Fk5uWy" };
const HOST = "related-1228.example";
const id = (n: number) => `00000000-0000-4000-9228-${String(n).padStart(12, "0")}`;
const db = () => getDb()!;

async function wipe() {
  await db().execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id::text LIKE '00000000-0000-4000-9228-%'`);
  await db().execute(sql`DELETE FROM x402_endpoints WHERE id::text LIKE '00000000-0000-4000-9228-%'`);
}

async function listing(n: number, path: string, o: { method?: string; network?: string; source?: string; status?: string } = {}) {
  const url = `https://${HOST}${path}`;
  const method = o.method ?? "GET";
  const network = o.network ?? BASE;
  await db().execute(sql`
    INSERT INTO x402_endpoints (id, resource_key, resource_url, source, method, network, pay_to, price_amount, status, canonical_url, resource_id, endpoint_hash, payee_id, first_seen_at, last_seen_at)
    VALUES (${id(n)}::uuid, ${normalizeResourceKey(url)}, ${url}, ${o.source ?? "cdp_bazaar"}, ${method}, ${network}, ${PAY[network]}, '1000', ${o.status ?? "active"},
            ${canonicalUrl(url)!.url}, ${resourceId(method, url)}, ${endpointHash(url)}, ${payeeId(network, PAY[network]!)}, now() - interval '9 days' + ${n} * interval '1 minute', now())`);
}

async function bought(n: number, seq: number, network: string, day: string, o: { code?: number; blind?: boolean } = {}) {
  const tx = `0x${String(seq).padStart(64, "9")}`;
  const code = o.code ?? 200;
  await db().execute(sql`
    INSERT INTO x402_l1_purchases (endpoint_id, status, network, pay_to, tx_hash, http_status_paid, payload_non_empty, settlement_verified, attempted_at, spent_units, amount_units, auth_nonce, blind_until)
    VALUES (${id(n)}::uuid, 'settled', ${network}, ${PAY[network]}, ${tx}, ${code}, ${code === 200}, true, ${`${day}T10:00:00Z`}::timestamptz, '1000', '1000', ${tx}, ${o.blind ? "2999-01-01T00:00:00Z" : null}::timestamptz)`);
}

const ask = async (path: string, o: { method?: string; network?: string } = {}) =>
  checkSellerOutput.parse(await checkSeller(mcpDeps(), { url: `https://${HOST}${path}`, ...o }));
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
    `vet402 lists this URL with POST. For that record, check it again with method=POST: https://vet402.com/api/v1/check?url=${encodeURIComponent(`https://${HOST}/search`)}&method=POST`,
  );
  const raw = await checkSeller(mcpDeps(), { url: `https://${HOST}/search`, method: "GET" });
  assert.equal(Object.keys(raw)[0], "next_action");
  assert.equal((await ask("/zzz")).next_action, null);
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
