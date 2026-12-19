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