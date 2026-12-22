// 手持ちの支払い資産で直接払える出品の案内（SubEtha 同等の計画 段3・#14 第1段・2026-12-22）。
// GET /api/v1/find と MCP find_x402_sellers の pay_network・pay_asset。読むだけ。お金は動かさない。
//
// Run: env -u DATABASE_URL npx tsx --test tests/find-pay-with.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PgDialect } from "drizzle-orm/pg-core";
import type { FindListing } from "@/lib/find/reads";
import { handleFind, type FindDeps } from "@/lib/find/find-handler";
import {
  filterPayable,
  parsePayWith,
  PAY_WITH_RULE,
  payWithPublicFields,
  payWithSql,
  payWithVerdict,
  type PayWith,
  type PayWithReader,
  type PayWithRecord,
} from "@/lib/find/pay-with";
import { findSellers } from "@/lib/mcp/tools";
import { findSellersOutput } from "@/lib/mcp/schemas";
import { assertFindSellersOk } from "./helpers/find-origin-main-legacy";

delete process.env.DATABASE_URL;
delete process.env.PROTECT_RANKING_BLEND_ENABLED;

const CELO_USDC = "0xcebA9300f2b948710d2653dD7B07f33A8B32118C";
const SOLANA = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const SOLANA_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

function row(partial: Partial<FindListing> & Pick<FindListing, "url" | "resourceKey" | "observatoryId">): FindListing {
  return {
    description: "Weather API",
    priceAmount: "10000",
    network: "eip155:8453",
    delivered30d: 20,
    paidAttempts30d: 20,
    lastAttemptAt: "2026-12-20T10:00:00.000Z",
    ...partial,
  };
}

// 4 件とも weather に合い、配達の足切りを越える。b と d が Celo USDC を受ける。c は順位 1 位だが Base だけ。
// d は 4 位（返す 3 件の外）。上位 3 件だけを照合すると d を落とす。
const POOL: FindListing[] = [
  row({ observatoryId: "c", url: "https://c.example/weather", resourceKey: "c.example/weather", delivered30d: 40, paidAttempts30d: 40 }),
  row({ observatoryId: "b", url: "https://b.example/weather", resourceKey: "b.example/weather", delivered30d: 20, paidAttempts30d: 20 }),
  row({ observatoryId: "a", url: "https://a.example/weather", resourceKey: "a.example/weather", delivered30d: 10, paidAttempts30d: 12 }),
  row({ observatoryId: "d", url: "https://d.example/weather", resourceKey: "d.example/weather", delivered30d: 8, paidAttempts30d: 10 }),
];

const B_RECORD: PayWithRecord = {
  accept: { network: "eip155:42220", asset: CELO_USDC, amount: "10000", payTo: "0x1111111111111111111111111111111111111111", scheme: "exact" },
  paidAttemptsOnAsset30d: 3,
  deliveredOnAsset30d: 3,
  lastDeliveredOnAssetAt: "2026-12-21T00:00:00Z",
  lastDeliveredOnAssetTx: `0x${"ab".repeat(32)}`,
  lastDeliveredOnAssetNetwork: "eip155:42220",
};

function stubReader(seen: { ids: string[]; pw: PayWith | null }): PayWithReader {
  return async (ids, pw) => {
    seen.ids = [...ids];
    seen.pw = pw;
    const out = new Map<string, PayWithRecord>();
    if (ids.includes("b")) out.set("b", B_RECORD);
    if (ids.includes("d")) out.set("d", { ...B_RECORD, paidAttemptsOnAsset30d: 0, deliveredOnAsset30d: 0, lastDeliveredOnAssetAt: null, lastDeliveredOnAssetTx: null, lastDeliveredOnAssetNetwork: null });
    return out;
  };
}

function findDeps(seen: { ids: string[]; pw: PayWith | null }): FindDeps {
  return {
    findAlternatives: async () => ({ fetchedAt: "2026-12-22T00:00:00.000Z", listings: POOL }),
    db: null,
    payWithRecords: stubReader(seen),
  };
}

// ------------------------------------------------------------
// 入力の読み方
// ------------------------------------------------------------

test("parsePayWith: symbol USDC on Celo resolves to the Celo USDC address in lower case", () => {
  const r = parsePayWith("eip155:42220", "usdc");
  assert.ok(r.ok && r.value);
  assert.equal(r.value.network, "eip155:42220");
  assert.equal(r.value.asset, CELO_USDC.toLowerCase());
  assert.equal(r.value.symbol, "USDC");
  assert.equal(r.value.evm, true);
});

test("parsePayWith: slug base and solana map to CAIP-2, Solana mint keeps its case", () => {
  const base = parsePayWith("base", "USDC");
  assert.ok(base.ok && base.value);
  assert.equal(base.value.network, "eip155:8453");
  assert.ok(base.value.networkIds.includes("base") && base.value.networkIds.includes("eip155:8453"));
  const sol = parsePayWith("solana", "USDC");
  assert.ok(sol.ok && sol.value);
  assert.equal(sol.value.network, SOLANA);
  assert.equal(sol.value.asset, SOLANA_USDC);
  assert.equal(sol.value.evm, false);
  const poly = parsePayWith("polygon", "USDC");
  assert.ok(poly.ok && poly.value);
  assert.equal(poly.value.asset, "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359");
});

test("parsePayWith: both absent is no filter, one alone or unknown values are invalid_pay_with", () => {
  assert.deepEqual(parsePayWith(null, null), { ok: true, value: null });
  assert.deepEqual(parsePayWith(undefined, undefined), { ok: true, value: null });
  const reason = (n: string | null, a: string | null) => {
    const r = parsePayWith(n, a);
    return r.ok ? "ok" : r.reason;
  };
  assert.equal(reason("eip155:8453", null), "missing_pay_asset");
  assert.equal(reason(null, "USDC"), "missing_pay_network");
  assert.equal(reason("notachain", "USDC"), "unknown_pay_network");
  assert.equal(reason("eip155:8453", "0x123"), "invalid_pay_asset");
  // Robinhood Chain に USDC の表は無い。推測しない。
  assert.equal(reason("eip155:4663", "USDC"), "unknown_asset_symbol");
  assert.equal(reason("eip155:8453", "DOGE"), "invalid_pay_asset");
});

// ------------------------------------------------------------
// SQL: accepts[] の鎖と資産の照合・購入の数え方
// ------------------------------------------------------------

function render(pw: PayWith): { sql: string; params: unknown[] } {
  return new PgDialect().sqlToQuery(payWithSql(["b"], pw, 30));
}

test("payWithSql: EVM compares asset without case, on raw_accepts and on the purchase ledger", () => {
  const r = parsePayWith("eip155:42220", "USDC");
  assert.ok(r.ok && r.value);
  const q = render(r.value);
  assert.match(q.sql, /jsonb_array_elements\(/);
  assert.match(q.sql, /raw_accepts/);
  assert.match(q.sql, /lower\(a\.value->>'asset'\) = \$\d+::text/);
  assert.match(q.sql, /lower\(pu\.asset\) = \$\d+::text/);
  // 購入は 2 か所（数える所と最新の配達）とも、その鎖とその資産で絞る。
  assert.equal(q.sql.match(/pu\.network = ANY\(/g)?.length, 2);
  assert.equal(q.sql.match(/lower\(pu\.asset\) = /g)?.length, 2);
  assert.match(q.sql, /blind_until IS NULL OR pu\.blind_until <= now\(\)/);
  assert.ok(q.params.includes(CELO_USDC.toLowerCase()));
  // 書き込みの語が無い（読むだけ）。
  assert.doesNotMatch(q.sql, /\b(INSERT|UPDATE|DELETE)\b/i);
});

test("payWithSql: Solana compares the mint exactly", () => {
  const r = parsePayWith(SOLANA, SOLANA_USDC);
  assert.ok(r.ok && r.value);
  const q = render(r.value);
  assert.match(q.sql, /a\.value->>'asset' = \$\d+::text/);
  assert.doesNotMatch(q.sql, /lower\(a\.value->>'asset'\)/);
  assert.ok(q.params.includes(SOLANA_USDC));
});

test("pay-with module reads no payment path", () => {
  const src = readFileSync("src/lib/find/pay-with.ts", "utf8");
  assert.doesNotMatch(src, /@\/lib\/(payments|billing|settlement|spend)/);
  assert.doesNotMatch(src, /l1-runner|x402-payer|reserveSpend/);
});

// ------------------------------------------------------------
// 判定と公開の欄
// ------------------------------------------------------------

test("payWithVerdict: three states from the paid tests with this asset", () => {
  assert.equal(payWithVerdict(B_RECORD), "delivered_with_this_asset");
  assert.equal(
    payWithVerdict({ ...B_RECORD, deliveredOnAsset30d: 0 }),
    "paid_with_this_asset_not_delivered",
  );
  assert.equal(
    payWithVerdict({ ...B_RECORD, deliveredOnAsset30d: 0, paidAttemptsOnAsset30d: 0 }),
    "delivered_with_other_payment_only",
  );
});

test("payWithPublicFields: tx link only for a well-formed tx on a chain with an explorer", () => {
  const f = payWithPublicFields(B_RECORD).pay_with;
  assert.equal(f.last_delivered_on_asset_tx_url, `https://celoscan.io/tx/0x${"ab".repeat(32)}`);
  assert.equal(f.accept.pay_to, B_RECORD.accept.payTo);
  const none = payWithPublicFields({ ...B_RECORD, lastDeliveredOnAssetTx: "not-a-tx" }).pay_with;
  assert.equal(none.last_delivered_on_asset_tx_url, null);
});

test("filterPayable keeps rank order and counts the rest", () => {
  const recs = new Map<string, PayWithRecord>([["a", B_RECORD], ["c", B_RECORD]]);
  const { payable, notPayable } = filterPayable(POOL, recs);
  assert.deepEqual(payable.map((s) => s.observatoryId), ["c", "a"]);
  assert.equal(notPayable, 2);
});

// ------------------------------------------------------------
// REST GET /api/v1/find
// ------------------------------------------------------------

test("GET /api/v1/find with pay_network and pay_asset returns only payable sellers with pay_with", async () => {
  const seen = { ids: [] as string[], pw: null as PayWith | null };
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=weather&pay_network=eip155:42220&pay_asset=USDC"),
    findDeps(seen),
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.alternatives.map((a: { url: string }) => a.url), [
    "https://b.example/weather",
    "https://d.example/weather",
  ]);
  const alt = body.alternatives[0];
  assert.equal(alt.rank, 1);
  assert.equal(alt.next, 2);
  assert.equal(body.alternatives[1].pay_with.verdict, "delivered_with_other_payment_only");
  assert.equal(alt.pay_with.verdict, "delivered_with_this_asset");
  assert.equal(alt.pay_with.accept.asset, CELO_USDC);
  assert.equal(alt.pay_with.delivered_on_asset_30d, 3);
  assert.deepEqual(body.pay_with, {
    network: "eip155:42220",
    asset: CELO_USDC.toLowerCase(),
    symbol: "USDC",
    payable: 2,
    not_payable: 2,
    rule: PAY_WITH_RULE,
  });
  // 3 件に切る前の、job に合う全件を照合している（上位 3 件だけではない）。
  assert.deepEqual([...seen.ids].sort(), ["a", "b", "c", "d"]);
});

test("GET /api/v1/find without pay params is unchanged and does not read pay records", async () => {
  const seen = { ids: [] as string[], pw: null as PayWith | null };
  const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=weather"), findDeps(seen));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.alternatives.map((a: { url: string }) => a.url), [
    "https://c.example/weather",
    "https://b.example/weather",
    "https://a.example/weather",
  ]);
  assert.equal(body.pay_with, undefined);
  assert.equal(body.alternatives[0].pay_with, undefined);
  assert.equal(seen.pw, null);
});

test("GET /api/v1/find: one of pay_network and pay_asset alone is 400 invalid_pay_with", async () => {
  const seen = { ids: [] as string[], pw: null as PayWith | null };
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=weather&pay_network=eip155:42220"),
    findDeps(seen),
  );
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "invalid_pay_with");
  assert.equal(body.reason, "missing_pay_asset");
});

test("GET /api/v1/find: pay params pass the unknown-query guard", async () => {
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=weather&pay_network=base&pay_asset=USDC&nope=1"),
    findDeps({ ids: [], pw: null }),
  );
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "invalid_query");
  assert.ok(body.allowed.includes("pay_network") && body.allowed.includes("pay_asset"));
});

// ------------------------------------------------------------
// MCP find_x402_sellers
// ------------------------------------------------------------

const MCP_DEPS = {
  resolve: (async () => ({ resource: null, endpoints: [] })) as never,
  decide: (async () => ({})) as never,
  l1Purchases: async () => [],
  sellerPage: {} as never,
  hostExtras: async () => ({}) as never,
  findAlternatives: async () => ({ fetchedAt: "2026-12-22T00:00:00.000Z", listings: POOL }),
  findUntested: async () => [
    { observatoryId: "u", url: "https://u.example/weather", description: "Weather", priceAmount: "1000", network: "eip155:42220" },
  ],
};

test("find_x402_sellers with pay_network and pay_asset: payable sellers only, untested empty, schema holds", async () => {
  const seen = { ids: [] as string[], pw: null as PayWith | null };
  const out = await findSellers({ ...MCP_DEPS, payWithRecords: stubReader(seen) } as never, {
    query: "weather",
    pay_network: "celo",
    pay_asset: "USDC",
    limit: 2,
  });
  assertFindSellersOk(out);
  assert.deepEqual(out.sellers.map((s) => s.url), ["https://b.example/weather", "https://d.example/weather"]);
  assert.equal(out.sellers[0]!.pay_with?.verdict, "delivered_with_this_asset");
  assert.deepEqual(out.untested, []);
  assert.equal(out.pay_with?.payable, 2);
  assert.equal(out.pay_with?.not_payable, 2);
  const parsed = findSellersOutput.safeParse(out);
  assert.ok(parsed.success, parsed.success ? "" : parsed.error.message);
});

test("find_x402_sellers: pay_asset without pay_network is invalid_pay_with", async () => {
  const out = await findSellers(MCP_DEPS as never, { query: "weather", pay_asset: "USDC" });
  assert.equal(out, "invalid_pay_with");
});

test("find_x402_sellers without pay args keeps untested and has no pay_with", async () => {
  const out = await findSellers(MCP_DEPS as never, { query: "weather" });
  assertFindSellersOk(out);
  assert.equal(out.pay_with, undefined);
  assert.equal(out.untested.length, 1);
  assert.equal(out.sellers[0]!.pay_with, undefined);
});

// ------------------------------------------------------------
// 公開の英語
// ------------------------------------------------------------

test("PAY_WITH_RULE: plain public English", () => {
  for (const bad of [/\bwe\b/i, /\bour\b/i, /\bus\b/i, /\u2014/, /;/, /, not /]) {
    assert.doesNotMatch(PAY_WITH_RULE, bad);
  }
});
