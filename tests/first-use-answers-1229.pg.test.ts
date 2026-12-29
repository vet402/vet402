// 初めて使う AI の答えを、本物の表から（TEST_DATABASE_URL 必須）: 目録の条件・近い path・届かなかった試しの事実。判定と理由の符号は、足した欄の前後で同じ。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { canonicalUrl, endpointHash, payeeId, resourceId } from "@/lib/ids/canonical";
import { normalizeResourceKey } from "@/lib/observatory/catalog-source";
import { decisionCache } from "@/lib/decision/cache";
import { mcpDeps } from "@/lib/mcp/deps";
import { checkSeller } from "@/lib/mcp/tools";
import { handleCheck } from "@/lib/api/check-handler";
import { withPaidShape } from "@/lib/api/check-answer-notes";
import { __resetCheckSellerLatencyHelpersForTests } from "@/lib/api/check-seller-cache";
import { decide } from "@/lib/decision/decide";
import { CLOSE_PATH_NEXT } from "@/lib/resolve/related-listings";

const TEST_URL = process.env.TEST_DATABASE_URL;
const skip = !TEST_URL || !/localhost|127\.0\.0\.1/.test(TEST_URL);
if (!skip) process.env.DATABASE_URL = TEST_URL;
process.env.PROXY_HEADER_SOURCE = "generic";

const BASE = "eip155:8453";
const CELO = "eip155:42220";
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const CELO_USDC = "0xcebA9300f2b948710d2653dD7B07f33A8B32118C";
const PAYEE = `0x${"cd".repeat(20)}`;
const HOST = "first-use-1229.example";
const id = (n: number) => `00000000-0000-4000-9229-${String(n).padStart(12, "0")}`;
const db = () => getDb()!;

const wipe = async () => {
  await db().execute(sql`DELETE FROM x402_l1_purchases WHERE endpoint_id::text LIKE '00000000-0000-4000-9229-%'`);
  await db().execute(sql`DELETE FROM x402_endpoints WHERE id::text LIKE '00000000-0000-4000-9229-%'`);
};
async function listing(n: number, path: string, accepts: unknown = null) {
  const url = `https://${HOST}${path}`;
  await db().execute(sql`
    INSERT INTO x402_endpoints (id, resource_key, resource_url, source, method, network, price_asset, pay_to, price_amount, raw_accepts, status, canonical_url, resource_id, endpoint_hash, payee_id, first_seen_at, last_seen_at)
    VALUES (${id(n)}::uuid, ${normalizeResourceKey(url)}, ${url}, 'cdp_bazaar', 'GET', ${BASE}, ${BASE_USDC}, ${PAYEE}, '1000', ${accepts === null ? null : JSON.stringify(accepts)}::jsonb, 'active',
            ${canonicalUrl(url)!.url}, ${resourceId("GET", url)}, ${endpointHash(url)}, ${payeeId(BASE, PAYEE)}, now() - interval '9 days', now())`);
}
async function bought(n: number, seq: number, status: string, code: number, daysAgo: number) {
  const tx = `0x${String(seq).padStart(64, "7")}`;
  await db().execute(sql`
    INSERT INTO x402_l1_purchases (endpoint_id, status, network, asset, pay_to, tx_hash, http_status_paid, payload_non_empty, settlement_verified, attempted_at, spent_units, amount_units, auth_nonce)
    VALUES (${id(n)}::uuid, ${status}, ${BASE}, ${BASE_USDC}, ${PAYEE}, ${status === "settled" ? tx : null}, ${code}, ${code === 200}, ${status === "settled"}, now() - ${daysAgo}::int * interval '1 day', '1000', '1000', ${tx})`);
}

type Body = Record<string, unknown> & { summary: { do: string; answer: string; next: string }; delivery: Record<string, unknown>; related_listings: Record<string, string>[]; same_host_listings: { url: string }[]; reason_codes: string[]; recommendation: string | null };
let caller = 0;
async function ask(path: string, extra = ""): Promise<Body> {
  decisionCache.clear();
  __resetCheckSellerLatencyHelpersForTests();
  const res = await handleCheck(new Request(`https://vet402.com/api/v1/check?url=${encodeURIComponent(`https://${HOST}${path}`)}${extra}`, { headers: { "x-forwarded-for": `203.0.113.${++caller}` } }), mcpDeps(), { completeUrl: true });
  assert.equal(res.status, 200);
  return (await res.json()) as Body;
}

before(async () => {
  if (skip) return;
  await wipe();
  await listing(1, "/fx/quote", [
    { scheme: "exact", network: BASE, asset: BASE_USDC, amount: "1000", payTo: PAYEE },
    { scheme: "exact", network: CELO, asset: CELO_USDC, amount: "2500", payTo: PAYEE },
  ]);
  await listing(2, "/apis/v2/reddit/post/comments");
  await listing(3, "/apis/v2/other/users");
  await listing(4, "/paid/fails");
  await listing(5, "/paid/works");
  await bought(4, 1, "settled", 400, 3);
  for (const d of [1, 2]) await bought(4, 10 + d, "settle_failed", 402, d);
  await bought(5, 20, "settled", 200, 1);
  // 一覧に入らないほど新しい掲載で埋める。
  for (let i = 0; i < 60; i++) await listing(100 + i, `/bulk/item${i}`);
});
after(async () => {
  if (skip) return;
  await wipe();
});

test("買った記録の無い掲載: 聞かれた網の目録の条件を出し、WARN のまま人に聞かせる", { skip }, async () => {
  const base = await ask("/fx/quote");
  assert.deepEqual([base.recommendation, base.verified_terms, base.summary.do], ["WARN", null, "ask_user"]);
  assert.deepEqual([(base.listed_terms as Record<string, string>).network, (base.listed_terms as Record<string, string>).amount], [BASE, "1000"]);
  assert.match(String((base.listed_terms as Record<string, string>).about), /unconfirmed by vet402/);
  const delivered = await ask("/paid/works");
  assert.notEqual(delivered.verified_terms, null);
  assert.equal("listed_terms" in delivered, false, "確かめた条件がある答えには出さない");
});

test("届かなかった試し: 支払いの状態と応答の番号ごとの数を、答えと要約の両方で言う", { skip }, async () => {
  const out = await ask("/paid/fails");
  const full = (await checkSeller(mcpDeps(), { url: `https://${HOST}/paid/fails` })).delivery!.not_delivered;
  assert.deepEqual(full, [{ status: "settle_failed", http_status: 402, count: 2 }, { status: "settled", http_status: 400, count: 1 }]);
  assert.match(out.summary.answer, /3 paid attempts here in the last 30 days, and 0 delivered\./);
});

test("記録の無い path: 近い掲載を先に、その判定つきで出す。掲載が多いホストでも見つける", { skip }, async () => {
  const out = await ask("/apis/v2/reddit/comments");
  assert.equal(out.recommendation, null);
  assert.ok(out.summary.next.startsWith(CLOSE_PATH_NEXT), out.summary.next);
  const first = out.related_listings[0]!;
  assert.equal(first.url, `https://${HOST}/apis/v2/reddit/post/comments`);
  assert.match(first.about!, /^Did you mean this URL\?/);
  assert.equal(first.recommendation, "WARN");
  assert.equal(out.same_host_listings[0]!.url, `https://${HOST}/apis/v2/reddit/post/comments`);
  const far = await ask("/nothing/like/this");
  assert.equal(JSON.stringify(far).includes("Did you mean"), false);
});

test("足した欄は判定を変えない: 答えの判定と理由は判定の関数の答えと同じ。有料の答えの形も変わらない", { skip }, async () => {
  for (const [n, path] of [[1, "/fx/quote"], [4, "/paid/fails"], [5, "/paid/works"]] as const) {
    const out = await ask(path);
    decisionCache.clear();
    const direct = (await decide({ role: "payer", observatoryId: id(n), skipScore: true } as Parameters<typeof decide>[0]))!;
    assert.deepEqual([out.recommendation, out.reason_codes], [direct.recommendation, direct.reason_codes], path);
    const paid = JSON.stringify(withPaidShape(out as never));
    for (const field of ["listed_terms", "not_delivered", "listed_price"]) assert.equal(paid.includes(`"${field}"`), false, field);
  }
});
