// ============================================================
// Usebuy gateway catalog — parse・fetch・出どころの正典。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  fetchUsebuyCatalog,
  finishUsebuyCatalogFetch,
  parseUsebuyCatalogCapabilities,
  usebuyAvailableKeys,
  usebuyCatalogDocumentIsWellFormed,
  USEBUY_GATEWAY_HOST,
} from "@/lib/observatory/usebuy-catalog";
import { computeCatalogDiff } from "@/lib/observatory/catalog-diff";
import {
  LISTING_SOURCES,
  LISTING_SYNC_CRON_PATHS,
  USEBUY_CATALOG_PUBLIC_URL,
  USEBUY_CATALOG_SOURCE,
} from "@/lib/observatory/listing-sources";

const ROOT = process.cwd();
const FIXTURE = join(ROOT, "tests/fixtures/usebuy-catalog-sample.json");

test("parseUsebuyCatalogCapabilities: available=false は落とし、YouTube と Reddit だけ残る", () => {
  const body = JSON.parse(readFileSync(FIXTURE, "utf8"));
  const items = parseUsebuyCatalogCapabilities(body);
  assert.equal(items.length, 2);
  const keys = items.map((i) => i.resourceKey).sort();
  assert.deepEqual(keys, [
    "gateway.usebuy.ai/v1/social/reddit/posts/search",
    "gateway.usebuy.ai/v1/social/youtube/videos/search",
  ]);
  for (const item of items) {
    assert.equal(item.method, "POST");
    assert.equal(item.network, "eip155:42220");
    assert.equal(item.priceAmount, "5000");
    assert.ok(item.payTo?.startsWith("0x"));
  }
});

test("finishUsebuyCatalogFetch: 写しは complete=true・件数 2", () => {
  const body = JSON.parse(readFileSync(FIXTURE, "utf8"));
  assert.equal(usebuyCatalogDocumentIsWellFormed(body), true);
  const r = finishUsebuyCatalogFetch(body);
  assert.equal(r.complete, true);
  assert.equal(r.items.length, 2);
});

test("finishUsebuyCatalogFetch: 形が欠けた 200 は complete=false（delist に使わない）", () => {
  assert.equal(finishUsebuyCatalogFetch({}).complete, false);
  assert.equal(finishUsebuyCatalogFetch({ payment: { payTo: "0x" + "1".repeat(40) }, capabilities: [] }).complete, false);
  assert.equal(finishUsebuyCatalogFetch(null).complete, false);
});

test("computeCatalogDiff: complete=false の空集合は usebuy_catalog 行も delist イベントにしない", () => {
  const prevKey = "gateway.usebuy.ai/v1/social/youtube/videos/search";
  const events = computeCatalogDiff({
    prevKeys: new Set([prevKey]),
    currentKeys: new Set(),
    currentComplete: false,
    knownEndpoints: new Map([[prevKey, { status: "active", qualityCalls30d: null }]]),
    currentQuality: new Map(),
  });
  assert.equal(events.length, 0);
});

test("fetchUsebuyCatalog: 写し 1 回で complete=true", async () => {
  const body = readFileSync(FIXTURE, "utf8");
  const r = await fetchUsebuyCatalog({
    fetchImpl: async () => new Response(body, { headers: { "content-type": "application/json" } }),
  });
  assert.equal(r.complete, true);
  assert.equal(r.items.length, 2);
});

test("fetchUsebuyCatalog: 非 ok・throw・空 JSON・読めない JSON はいずれも complete=false", async () => {
  const down = await fetchUsebuyCatalog({ fetchImpl: async () => new Response("nope", { status: 503 }) });
  assert.equal(down.items.length, 0);
  assert.equal(down.complete, false);

  const thrown = await fetchUsebuyCatalog({
    fetchImpl: async () => {
      throw new Error("ECONNRESET");
    },
  });
  assert.equal(thrown.complete, false);

  const emptyJson = await fetchUsebuyCatalog({
    fetchImpl: async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
  });
  assert.equal(emptyJson.complete, false);

  const badJson = await fetchUsebuyCatalog({
    fetchImpl: async () => new Response("{not-json", { status: 200, headers: { "content-type": "application/json" } }),
  });
  assert.equal(badJson.complete, false);
  assert.equal(badJson.lastPageError, "unreadable_body");
});

test("出どころの正典: aux cron と URL・ghostDelisted 指標", () => {
  const src = LISTING_SOURCES.find((s) => s.source === USEBUY_CATALOG_SOURCE);
  assert.ok(src);
  assert.equal(src.url, USEBUY_CATALOG_PUBLIC_URL);
  assert.equal(LISTING_SYNC_CRON_PATHS[USEBUY_CATALOG_SOURCE], "/api/cron/catalog-sync-aux");
  const route = readFileSync(join(ROOT, "src/app/api/cron/catalog-sync-aux/route.ts"), "utf8");
  assert.match(route, /await syncUsebuyCatalog\(\)/);
  assert.match(route, /ghostDelisted: ub\.ghostDelisted/);
  const mod = readFileSync(join(ROOT, "src/lib/observatory/usebuy-catalog.ts"), "utf8");
  assert.match(mod, /syncCatalog\(\{ fetchResult, today, source: USEBUY_CATALOG_SOURCE \}\)/);
  assert.equal(USEBUY_GATEWAY_HOST, "gateway.usebuy.ai");
});
const OPTIONS_BODY = {
  payment: {
    payTo: "0x" + "2".repeat(40),
    chainId: 42220,
    scheme: "exact",
    tokens: [{ asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C" }],
  },
  capabilities: [
    { available: true, method: "POST", url: "https://gateway.usebuy.ai/v1/browser/sessions", priceOptions: [{ atomic: "12000" }, { atomic: "3606" }, { atomic: "9060" }] },
    { available: true, method: "POST", url: "https://gateway.usebuy.ai/v1/unpriced", priceOptions: [{ usd: "0.1" }] },
    { available: false, method: "POST", url: "https://gateway.usebuy.ai/v1/off", priceOptions: [{ atomic: "10" }] },
    { available: true, method: "POST", url: "https://other.example/v1/x", price: { atomic: "10" } },
    { available: true, method: "POST", url: "not a url", price: { atomic: "10" } },
    null,
  ],
};

test("選べる値段だけの口は、一番安い値段で取り込む（数として比べる）", () => {
  const items = parseUsebuyCatalogCapabilities({ ...OPTIONS_BODY, capabilities: OPTIONS_BODY.capabilities.slice(0, 4) });
  assert.deepEqual(items.map((i) => [i.resourceKey, i.priceAmount]), [["gateway.usebuy.ai/v1/browser/sessions", "3606"]]);
});

test("available の口は、値段が読めなくても「載っている」に数え、売り切れと別ホストは数えない", () => {
  const keys = ["gateway.usebuy.ai/v1/browser/sessions", "gateway.usebuy.ai/v1/unpriced"];
  assert.deepEqual(usebuyAvailableKeys(OPTIONS_BODY), keys);
  assert.deepEqual(finishUsebuyCatalogFetch({ ...OPTIONS_BODY, capabilities: OPTIONS_BODY.capabilities.slice(0, 4) }).retainKeys, keys);
  assert.deepEqual(usebuyAvailableKeys(null), []);
});
