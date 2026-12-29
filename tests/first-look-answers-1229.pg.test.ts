// 本物の表から: 上限より少ない件数の理由・聞かれた網で届いた数・domain の別名。判定は前と同じ（TEST_DATABASE_URL 必須。2026-12-29）。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { GET as resolveGet } from "@/app/api/v1/resolve/route";
import { __setCheckSellerCacheForTests } from "@/lib/api/check-seller-cache";
import { withPaidShape } from "@/lib/api/check-answer-notes";
import { getDb } from "@/lib/db/client";
import { x402Endpoints, x402L1Purchases } from "@/lib/db/schema";
import { decide, invalidateDecisionCache } from "@/lib/decision/decide";
import { handleFind } from "@/lib/find/find-handler";
import { resourceId } from "@/lib/ids/canonical";
import { mcpDeps } from "@/lib/mcp/deps";
import { findSellersOutput } from "@/lib/mcp/schemas";
import { checkSeller, findSellers } from "@/lib/mcp/tools";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_URL = process.env.TEST_DATABASE_URL;
const skip = !TEST_URL || !/localhost|127\.0\.0\.1/.test(TEST_URL);
if (!skip) {
  assertTestDatabaseIsNotProduction(TEST_URL);
  process.env.DATABASE_URL = TEST_URL;
}
process.env.PROXY_HEADER_SOURCE = "generic";
delete process.env.PROTECT_RANKING_BLEND_ENABLED;

const BASE = "eip155:8453";
const ARB = "eip155:42161";
const USDC: Record<string, string> = { [BASE]: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", [ARB]: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831" };
const PAY_TO = `0x${"7".repeat(40)}`;
const db = () => getDb()!;
const wipe = () => db().execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, customer_lists RESTART IDENTITY CASCADE`);
let n = 0;

async function add(host: string, buys: string[], amount = "1000"): Promise<string> {
  const url = `https://${host}/weather`;
  const [ep] = await db().insert(x402Endpoints).values({
    resourceKey: `${host}/weather`, resourceUrl: url, canonicalUrl: url, resourceId: resourceId("GET", url), source: "cdp_bazaar", network: BASE, method: "GET", payTo: PAY_TO, payeeId: `${BASE}:${PAY_TO}`,
    description: "Weather forecast for a city.", priceAmount: amount, priceAsset: USDC[BASE], status: "active",
    rawAccepts: [{ scheme: "exact", network: BASE, asset: USDC[BASE], amount, payTo: PAY_TO }],
  } as typeof x402Endpoints.$inferInsert).returning();
  for (const [i, network] of buys.entries())
    await db().insert(x402L1Purchases).values({
      endpointId: ep!.id, attemptedAt: new Date(Date.now() - (i + 1) * 3_600_000), status: "settled", httpStatusPaid: 200, payloadNonEmpty: true, settlementVerified: true,
      txHash: `0x${String(++n).padStart(64, "0")}`, network, payTo: PAY_TO, asset: USDC[network], amountUnits: amount, spentUnits: amount,
    } as never);
  return String(ep!.id);
}
async function find(query: string, options: object = { allowLimit: true, completeUrl: true, shortRule: true }) {
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?${query}`), { db: db(), findAlternatives: mcpDeps().findAlternatives! } as never, options);
  assert.equal(res.status, 200);
  return (await res.json()) as { alternatives: { url: string; check?: object }[]; fewer_than_limit?: string };
}

let mixed = "";
before(async () => {
  if (skip) return;
  await wipe();
  mixed = await add("mixed.example", [BASE, BASE, ARB]);
  await add("cheap.example", [BASE, BASE, BASE]);
  await add("dear.example", [BASE, BASE, BASE], "9000000");
  invalidateDecisionCache();
  __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
});
after(async () => {
  if (skip) return;
  __setCheckSellerCacheForTests(null);
  await wipe();
});

test("find: 上限より少ない時だけ、減った理由を数で言う。REST と MCP で同じ。並びと判定は変わらない", { skip }, async () => {
  const q = "q=weather&max_usd=0.05&pay_network=base";
  const few = await find(`${q}&limit=5`);
  assert.equal(few.alternatives.length, 2);
  assert.equal(few.fewer_than_limit, "limit is 5 and 2 are listed. Left out: 1 above max_usd.");
  const full = await find(`${q}&limit=2`);
  assert.equal("fewer_than_limit" in full, false);
  assert.deepEqual(full.alternatives.map((r) => r.url), few.alternatives.map((r) => r.url));
  assert.equal("fewer_than_limit" in (await find("q=weather", {})), false, "短い規則を使わない口（有料）には足さない");
  const mcp = await findSellers(mcpDeps(), { query: "weather", max_usd: "0.05", pay_network: "base", limit: 5 } as never);
  assert.ok(typeof mcp === "object" && "sellers" in mcp);
  assert.equal(findSellersOutput.safeParse(mcp).success, true);
  assert.equal(mcp.fewer_than_limit, few.fewer_than_limit);
});

test("find（MCP）: 大きさの上限で行が減ったら、文の件数も載せた件数に合わせる", { skip }, async () => {
  for (let i = 0; i < 10; i++) await add(`long-${i}.example`, [BASE, BASE, BASE]);
  await db().execute(sql`UPDATE x402_endpoints SET description = ${"Weather forecast for a city. ".repeat(20)}, raw_accepts = jsonb_set(raw_accepts::jsonb, '{0,extra}', to_jsonb(repeat('x', 200))) WHERE canonical_url LIKE 'https://long-%'`);
  invalidateDecisionCache();
  const mcp = await findSellers(mcpDeps(), { query: "weather", max_usd: "0.05", pay_network: "base", limit: 10 } as never);
  assert.ok(typeof mcp === "object" && "sellers" in mcp);
  const shown = mcp.sellers.length;
  assert.ok(shown > 0 && shown < 10 && mcp.truncated_fields?.includes("sellers"), `${shown}`);
  assert.ok(mcp.fewer_than_limit?.startsWith(`limit is 10 and ${shown} `), mcp.fewer_than_limit);
  assert.match(mcp.fewer_than_limit!, new RegExp(`${10 - shown} to keep this answer short`));
  assert.ok(Buffer.byteLength(JSON.stringify(mcp), "utf8") <= 7_000);
  assert.equal(findSellersOutput.safeParse(mcp).success, true);
});

test("check: 聞かれた網で届いた数は、その網で届いた購入の数。判定と理由は判定の関数の答えと同じで、有料の答えには無い", { skip }, async () => {
  for (const [network, want] of [[BASE, 2], [undefined, undefined]] as const) {
    const out = await checkSeller(mcpDeps(), { url: "https://mixed.example/weather", method: "GET", ...(network ? { network } : {}) });
    assert.deepEqual([out.delivery!.delivered, out.delivery!.delivered_on_asked_network], [3, want]);
    invalidateDecisionCache();
    const direct = (await decide({ role: "payer", observatoryId: mixed, skipScore: true } as Parameters<typeof decide>[0]))!;
    assert.deepEqual([out.recommendation, out.reason_codes], [direct.recommendation, direct.reason_codes]);
    assert.equal(JSON.stringify(withPaidShape(out)).includes("delivered_on_asked_network"), false);
  }
});

test("resolve: domain=… は q=… と同じ答え", { skip }, async () => {
  const get = async (query: string) => {
    const res = await resolveGet(new NextRequest(`https://vet402.com/api/v1/resolve?${query}`));
    return { status: res.status, body: (await res.json()) as { endpoints: unknown[] } };
  };
  const byQ = await get("q=mixed.example");
  assert.deepEqual([byQ.status, byQ.body.endpoints.length], [200, 1]);
  for (const query of ["domain=mixed.example", "domain=mixed.example&q=mixed.example"]) assert.deepEqual((await get(query)).body.endpoints, byQ.body.endpoints);
});
