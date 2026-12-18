import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCatalogItem } from "@/lib/observatory/catalog-source";
import {
  fetchIncentivDiscovery,
  INCENTIV_DISCOVERY_SOURCE,
  INCENTIV_DISCOVERY_URL,
  incentivPageLimit,
} from "@/lib/observatory/incentiv-discovery";
import { LISTING_SOURCES, LISTING_SYNC_CRON_PATHS } from "@/lib/observatory/listing-sources";

const FIXTURE = join(process.cwd(), "tests/fixtures/incentiv-discovery-page.json");
const ITEM = JSON.parse(readFileSync(FIXTURE, "utf8")).items[0];

test("Incentiv の 1 件: eip155:24101 と payTo", () => {
  const p = parseCatalogItem(ITEM);
  assert.equal(p.resourceUrl, "https://twin.unykorn.org/v1/chat/completions");
  assert.equal(p.network, "eip155:24101");
  assert.equal(p.payTo, "0x8f6db4e660c37a60dbeded5d7bf1716b9468f4b9");
  assert.equal(p.method, "POST");
});

test("incentivPageLimit は 100 以下", () => {
  assert.equal(incentivPageLimit(), 100);
  assert.equal(incentivPageLimit(200), 100);
});

test("fetchIncentivDiscovery: 本番 URL を読む", async () => {
  const seen: string[] = [];
  const r = await fetchIncentivDiscovery({
    fetchImpl: async (url: string) => {
      seen.push(url);
      return new Response(readFileSync(FIXTURE, "utf8"), { headers: { "content-type": "application/json" } });
    },
  });
  assert.equal(r.complete, true);
  assert.equal(r.totalCount, 151);
  assert.ok(seen[0]?.startsWith(INCENTIV_DISCOVERY_URL));
});

test("出どころの正典: LISTING_SOURCES と aux の cron", () => {
  const src = LISTING_SOURCES.find((s) => s.source === INCENTIV_DISCOVERY_SOURCE);
  assert.ok(src);
  assert.equal(src.url, "https://x402.incentiv.io/discovery/resources");
  assert.equal(LISTING_SYNC_CRON_PATHS[INCENTIV_DISCOVERY_SOURCE], "/api/cron/catalog-sync-aux");
  const route = readFileSync("src/app/api/cron/catalog-sync-aux/route.ts", "utf8");
  assert.match(route, /await syncIncentivDiscovery\(\)/);
});