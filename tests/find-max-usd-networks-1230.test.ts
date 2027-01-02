// 値段の上限は、公開の全部の網で「通る」か「通る書き方を教える」のどちらか（2026-12-30）。
// 案内した要求が 400 になる組を、網の表から機械的に探す。
import test from "node:test";
import assert from "node:assert/strict";
import { dollarAssetsOn } from "@/lib/answer-summary/amount";
import { maxUsdDecimalsOf, maxUnitsOf, parseCallFilter } from "@/lib/find/call-filter";
import { handleFind, type FindDeps } from "@/lib/find/find-handler";
import { maxUsdChains, payFilterMessage } from "@/lib/find/pay-filter-help";
import { parsePayWith, type PayWithRecord } from "@/lib/find/pay-with";
import type { FindListing } from "@/lib/find/reads";
import { findSellers } from "@/lib/mcp/tools";
import { publicChainCanonRows } from "@/lib/observatory/chains";

const NETS = publicChainCanonRows().filter((r) => r.network);
const EXTRA = ["algorand"];
const row = (id: string, network: string, extra: Partial<FindListing> = {}): FindListing => ({
  observatoryId: id, url: `https://${id}.example/weather`, resourceKey: `${id}.example/weather`, description: "Weather API", priceAsset: null, priceAmount: null,
  network, method: "GET", delivered30d: 20, paidAttempts30d: 20, lastAttemptAt: "2026-12-20T10:00:00.000Z", ...extra,
});
const rec = (network: string, asset: string, amount: string): PayWithRecord => ({
  accept: { network, asset, amount, payTo: "payee", scheme: "exact" },
  paidAttemptsOnAsset30d: 1, deliveredOnAsset30d: 1, lastDeliveredOnAssetAt: null, lastDeliveredOnAssetTx: null, lastDeliveredOnAssetNetwork: null,
});
const deps = (pool: FindListing[] = [], records = new Map<string, PayWithRecord>()): FindDeps => ({
  findAlternatives: async () => ({ fetchedAt: "2026-12-25T00:00:00.000Z", listings: pool }), db: null,
  payWithRecords: async () => records, declaredSchemas: async () => new Map(),
});
const FREE = { allowLimit: true, completeUrl: true, shortRule: true } as const;
const ask = (query: string, d = deps()) => handleFind(new Request(`https://vet402.com/api/v1/find?q=weather&${query}`), d, FREE);
const guided = (message: string): string[] => [...message.matchAll(/(?:max_usd|pay_network)=[^\s,]+/g)].map((m) => m[0].replace(/[.]$/, ""));

test("a price cap works on every public chain where vet402 knows a dollar asset, spelled every way it is published", async () => {
  for (const r of NETS) {
    for (const name of new Set([r.network, ...r.spellings])) {
      const res = await ask(`max_usd=0.05&pay_network=${encodeURIComponent(name)}`);
      assert.equal(res.status, dollarAssetsOn(r.network).length > 0 ? 200 : 400, name);
    }
  }
  for (const n of EXTRA) assert.equal((await ask(`max_usd=0.05&pay_network=${n}`)).status, 200, n);
  for (const n of ["solana", "polygon", "stellar", "hedera", "arbitrum", "celo", "avalanche", "arc"]) assert.equal((await ask(`max_usd=0.05&pay_network=${n}&pay_asset=USDC`)).status, 200, n);
});

test("every request that a 400 names is accepted when it is sent", async () => {
  let seen = 0;
  const bad = ["max_usd=0.05&pay_asset=EURC", "max_usd=0.05&pay_asset=USDC", "max_usd=0.05&pay_asset=NOPE!", "max_usd=0", "max_usd=1e3", "", "call=plain_get&max_usd=0.05", "call=x&max_usd=0.05", "call=plain_get"];
  const nets = [...NETS.map((r) => r.network), ...EXTRA, "nochain", null];
  for (const n of nets)
    for (const b of bad) {
      const query = [b, n === null ? "" : `pay_network=${encodeURIComponent(n)}`].filter(Boolean).join("&");
      const res = await ask(query);
      if (res.status === 200) continue;
      const { message, reason } = (await res.json()) as { message: string; reason?: string };
      if (!reason) continue;
      const next = guided(message);
      assert.ok(next.length > 0 || /Leave pay_network, pay_asset and max_usd out/.test(message), `${query}: ${message}`);
      for (const q of next) {
        assert.equal((await ask(q)).status, 200, `${query} → ${q}`);
        seen++;
      }
      assert.doesNotMatch(message, /—|;|, not /);
    }
  assert.ok(seen > 60, String(seen));
});

test("the cap is compared in the decimals of the asset", async () => {
  // Stellar の USDC は 7 桁、BNB Chain の USD1 は 18 桁。どれも 0.02 ドルの売り手と 0.03 ドルの売り手。
  const scenes: [string, string, string][] = [
    ["solana", "20000", "30000"], ["polygon", "20000", "30000"], ["base", "20000", "30000"], ["hedera", "20000", "30000"], ["algorand", "20000", "30000"],
    ["stellar", "200000", "300000"], ["bsc", "20000000000000000", "30000000000000000"],
  ];
  for (const [net, ok, over] of scenes) {
    const records = new Map([["cheap", rec(net, "x", ok)], ["dear", rec(net, "x", over)]]);
    const res = await ask(`max_usd=0.02&pay_network=${net}`, deps([row("cheap", net), row("dear", net)], records));
    const body = await res.json();
    assert.deepEqual(body.alternatives.map((a: { url: string }) => a.url), ["https://cheap.example/weather"], net);
    assert.equal(body.left_out.over_max, 1, net);
  }
  assert.equal(maxUnitsOf(1n, 7), 10n);
  assert.equal(maxUnitsOf(1_500_000n, 2), 150n);
  const mixed = parsePayWith("base", "USDC");
  assert.ok(mixed.ok && mixed.value);
  assert.equal(maxUsdDecimalsOf({ ...mixed.value, assets: [...mixed.value.assets, "0x1111111111111111111111111111111111111111"] }), null);
});

test("max_usd alone is accepted on free find", async () => {
  assert.equal((await ask("max_usd=0.05")).status, 200);
});

test("the MCP tool reads the cap with the same rule and names a call that works", async () => {
  const d = { ...deps(), findUntested: async () => [], listingDetails: async () => new Map() } as never;
  for (const r of NETS) {
    const out = await findSellers(d, { query: "weather", pay_network: r.network, max_usd: 0.05 });
    assert.equal(out === "invalid_pay_with", dollarAssetsOn(r.network).length === 0, r.network);
  }
});

test("the paid search takes what it took before", async () => {
  const paid = await handleFind(new Request("https://vet402.com/api/v1/paid/find?q=weather&max_usd=0.05&pay_network=solana"), deps());
  assert.equal(paid.status, 400);
  const params = new URLSearchParams("max_usd=0.05&pay_network=solana&pay_asset=USDC");
  const sol = parsePayWith("solana", "USDC");
  assert.equal(parseCallFilter(params, sol).ok, false);
  assert.equal(parseCallFilter(params, sol, true).ok, true);
});

test("the chain names in the message come from the table", () => {
  assert.ok(maxUsdChains().includes("Solana") && !maxUsdChains().includes("XRPL"));
  assert.match(payFilterMessage({ reason: "max_usd_needs_usdc", pay_network: "xrpl", max_usd: "0.05" }), /XRPL.*pay_network=xrpl:0&pay_asset=RLUSD without max_usd/);
});
