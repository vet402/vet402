// ============================================================
// Usebuy gateway catalog — parse・fetch・出どころの正典。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  fetchUsebuyCatalog,
  parseUsebuyCatalogCapabilities,
  USEBUY_GATEWAY_HOST,
} from "@/lib/observatory/usebuy-catalog";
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

test("fetchUsebuyCatalog: 写し 1 回で complete=true", async () => {
  const body = readFileSync(FIXTURE, "utf8");
  const r = await fetchUsebuyCatalog({
    fetchImpl: async () => new Response(body, { headers: { "content-type": "application/json" } }),
  });
  assert.equal(r.complete, true);
  assert.equal(r.items.length, 2);
});

test("出どころの正典: aux cron と URL", () => {
  const src = LISTING_SOURCES.find((s) => s.source === USEBUY_CATALOG_SOURCE);
  assert.ok(src);
  assert.equal(src.url, USEBUY_CATALOG_PUBLIC_URL);
  assert.equal(LISTING_SYNC_CRON_PATHS[USEBUY_CATALOG_SOURCE], "/api/cron/catalog-sync-aux");
  const route = readFileSync(join(ROOT, "src/app/api/cron/catalog-sync-aux/route.ts"), "utf8");
  assert.match(route, /await syncUsebuyCatalog\(\)/);
  const mod = readFileSync(join(ROOT, "src/lib/observatory/usebuy-catalog.ts"), "utf8");
  assert.match(mod, /syncCatalog\(\{ fetchResult, today, source: USEBUY_CATALOG_SOURCE \}\)/);
  assert.equal(USEBUY_GATEWAY_HOST, "gateway.usebuy.ai");
});